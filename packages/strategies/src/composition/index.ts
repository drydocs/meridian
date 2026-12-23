/**
 * Composition lifecycle: initialize each member once, call `step` then
 * `rebalance` for each tick, and call `close` once at run end. Every phase
 * drives members in declaration order, and returned orders retain that order.
 */
import { FixedPointDecimal, STROOPS_PER_UNIT } from "../types";
import type { AssetSymbol, SimulationTimestamp } from "../types";
import type {
  Order,
  PortfolioView,
  PositionView,
  Strategy,
  StrategyContext,
  StrategyInitParams,
} from "../strategy";
import type { VenuePortfolioView, VenuePosition } from "../venue";
import { allocateCapital } from "./capital-allocation";
import {
  enforceClamp,
  enforceReject,
  validateComposition,
  type CompositionConstraintConfig,
  type MemberView,
} from "./constraint-engine";
import {
  computeDriftRebalance,
  validateDriftRebalanceConfig,
  type DriftRebalanceConfig,
} from "./drift-rebalancer";
import {
  buildMemberDependencyMap,
  type MemberDependency,
  type NormalizedMemberDependency,
} from "./dependency-cascade";

/**
 * A member of a composed strategy. `allocation` is the fraction of the
 * composition's starting capital assigned to the member; allocations must
 * sum to one. Each member owns its strategy instance and its strategy config.
 * Optional `dependsOn` declarations record upstream members this member relies
 * on for dependency failure cascade analysis.
 */
export interface ComposedStrategyMember<TConfig = unknown> {
  readonly id: string;
  readonly strategy: Strategy<TConfig>;
  readonly allocation: FixedPointDecimal;
  readonly config: TConfig;
  readonly dependsOn?: readonly MemberDependency[] | undefined;
}

interface InitializedMember {
  readonly id: string;
  readonly strategy: Strategy<unknown>;
  readonly allocation: FixedPointDecimal;
  readonly config: unknown;
  readonly portfolio: (portfolio: PortfolioView) => MemberPortfolioView;
}

interface MemberRiskState {
  readonly initialCapital: FixedPointDecimal;
  readonly equitySeries: FixedPointDecimal[];
  readonly returns: FixedPointDecimal[];
}

/**
 * Composes multiple strategies into one `Strategy` suitable for `runBacktest`.
 *
 * Members are initialized and driven in declaration order. Each member gets
 * its allocated starting capital and a portfolio view containing only its
 * own positions; cash and total value remain views of the shared ledger.
 * Returned orders are tagged with the member id so same-asset positions stay
 * distinct in the runner's portfolio. Member ids cannot contain `/`, which
 * separates IDs in nested compositions.
 *
 * An optional `constraintConfig` applies composition-wide limits at init and
 * on every rebalance. The default enforcement mode is `reject`; `clamp`
 * trims aggregate-exposure orders that would breach an asset limit.
 *
 * An optional `driftConfig` enables target-weight drift rebalancing via a
 * threshold policy, a calendar policy, or both. When triggered, cross-member
 * transfer orders are generated (sells before buys, descending absolute drift,
 * ties broken by member declaration order) and validated against
 * `constraintConfig` together with member orders.
 */
export class ComposedStrategy implements Strategy<unknown> {
  readonly name = "composed-strategy";
  readonly memberAllocations: readonly {
    readonly id: string;
    readonly allocation: FixedPointDecimal;
  }[];
  readonly memberDependencies: ReadonlyMap<
    string,
    readonly NormalizedMemberDependency[]
  >;
  readonly #members: readonly InitializedMember[];
  readonly #constraintConfig: CompositionConstraintConfig | undefined;
  readonly #driftConfig: DriftRebalanceConfig | undefined;
  #lastDriftRebalanceTimestamp: SimulationTimestamp | null = null;
  #memberRiskState = new Map<string, MemberRiskState>();

  constructor(
    members: readonly ComposedStrategyMember<unknown>[],
    constraintConfig?: CompositionConstraintConfig,
    driftConfig?: DriftRebalanceConfig
  ) {
    if (members.length === 0) {
      throw new RangeError("a composed strategy requires at least one member");
    }

    const ids = new Set<string>();
    let allocation = 0n;
    for (const member of members) {
      if (member.id.trim().length === 0 || member.id.includes("/")) {
        throw new TypeError(
          'composed strategy member ids must be non-empty and must not contain "/"'
        );
      }
      if (ids.has(member.id)) {
        throw new TypeError(
          `duplicate composed strategy member id "${member.id}"`
        );
      }
      ids.add(member.id);

      const amount = member.allocation.toStroops();
      if (amount < 0n || amount > STROOPS_PER_UNIT) {
        throw new RangeError(
          `allocation for member "${member.id}" must be between 0 and 1`
        );
      }
      allocation += amount;
    }
    if (allocation !== STROOPS_PER_UNIT) {
      throw new RangeError(
        "composed strategy member allocations must sum to 1"
      );
    }

    if (driftConfig !== undefined) {
      validateDriftRebalanceConfig(driftConfig);
    }

    this.#members = members.map((member) => ({
      id: member.id,
      strategy: member.strategy,
      allocation: member.allocation,
      config: member.config,
      portfolio: (portfolio) => new MemberPortfolioView(portfolio, member.id),
    }));
    this.memberAllocations = this.#members.map(({ id, allocation }) => ({
      id,
      allocation,
    }));
    this.memberDependencies = buildMemberDependencyMap(members);
    this.#constraintConfig = constraintConfig;
    this.#driftConfig = driftConfig;
  }

  init(_params: StrategyInitParams<unknown>): void {
    this.#lastDriftRebalanceTimestamp = null;
    if (this.#constraintConfig !== undefined) {
      const emptyPortfolio: PortfolioView = {
        cash: _params.startingCapital,
        getPosition: () => undefined,
        positions: () => [],
        totalValue: () => _params.startingCapital,
      };
      const memberViews: MemberView[] = this.#members.map((member) => ({
        id: member.id,
        portfolio: member.portfolio(emptyPortfolio),
      }));
      enforceReject(
        validateComposition(
          this.#constraintConfig.constraints,
          memberViews,
          emptyPortfolio,
          new Map<AssetSymbol, FixedPointDecimal>()
        )
      );
    }

    const capital = _params.startingCapital.toStroops();
    const sign = capital < 0n ? -1n : 1n;
    const allocation = allocateCapital(
      FixedPointDecimal.fromStroops(capital * sign),
      this.#members.map(({ id, allocation: weight }) => ({
        id,
        weight,
      }))
    );
    const capitalByMember = new Map(
      allocation.map(({ id, amount }) => [
        id,
        FixedPointDecimal.fromStroops(amount.toStroops() * sign),
      ])
    );
    this.#memberRiskState = new Map(
      this.#members.map((member) => {
        const initialCapital = capitalByMember.get(member.id)!;
        return [
          member.id,
          {
            initialCapital,
            equitySeries: [initialCapital],
            returns: [],
          },
        ];
      })
    );
    for (const member of this.#members) {
      member.strategy.init({
        startingCapital: capitalByMember.get(member.id)!,
        config: member.config,
      });
    }
  }

  step(context: StrategyContext): void {
    for (const member of this.#members) {
      member.strategy.step(this.#memberContext(member, context));
    }
  }

  rebalance(context: StrategyContext): readonly Order[] {
    const memberOrders = this.#members.flatMap((member) =>
      this.#tagOrders(
        this.#memberNamespace(member.id, context.portfolio),
        member.strategy.rebalance(this.#memberContext(member, context))
      )
    );

    let orders: readonly Order[] = memberOrders;
    if (this.#driftConfig !== undefined) {
      if (this.#lastDriftRebalanceTimestamp === null) {
        this.#lastDriftRebalanceTimestamp = context.market.timestamp;
      }
      const driftResult = computeDriftRebalance(
        this.#driftConfig,
        this.#members.map((member) => ({
          id: this.#memberNamespace(member.id, context.portfolio),
          targetWeight: member.allocation,
        })),
        context.portfolio,
        context.market.prices,
        memberOrders,
        context.market.timestamp,
        this.#lastDriftRebalanceTimestamp
      );
      if (driftResult.triggered) {
        this.#lastDriftRebalanceTimestamp = context.market.timestamp;
      }
      if (driftResult.orders.length > 0) {
        orders = [...memberOrders, ...driftResult.orders];
      }
    }

    const config = this.#constraintConfig;
    if (config === undefined) return orders;

    const hasRiskBudgets =
      config.constraints.maxVolatility !== undefined ||
      config.constraints.maxDrawdown !== undefined ||
      config.constraints.maxLeverage !== undefined;

    const memberViews: MemberView[] = this.#members.map((member) => {
      const portfolio = member.portfolio(context.portfolio);
      if (!hasRiskBudgets) {
        return { id: member.id, portfolio };
      }

      const state = this.#memberRiskState.get(member.id);
      if (state === undefined) {
        return { id: member.id, portfolio };
      }

      const equity = this.#memberEquity(
        this.#memberNamespace(member.id, context.portfolio),
        state.initialCapital,
        context.portfolio,
        context.market.prices
      );
      const prevEquity = state.equitySeries[state.equitySeries.length - 1];
      if (prevEquity !== undefined && prevEquity.toStroops() > 0n) {
        state.returns.push(equity.sub(prevEquity).div(prevEquity));
      }
      state.equitySeries.push(equity);

      return {
        id: member.id,
        portfolio,
        equity,
        equitySeries: state.equitySeries,
        returns: state.returns,
      };
    });
    const validation = validateComposition(
      config.constraints,
      memberViews,
      context.portfolio,
      context.market.prices,
      orders
    );

    if ((config.mode ?? "reject") === "clamp") {
      return enforceClamp(
        validation,
        orders,
        context.market.prices,
        context.portfolio.totalValue(context.market.prices),
        context.portfolio
      ).orders;
    }

    enforceReject(validation);
    return orders;
  }

  close(context: StrategyContext): readonly Order[] {
    return this.#members.flatMap((member) =>
      this.#tagOrders(
        this.#memberNamespace(member.id, context.portfolio),
        member.strategy.close(this.#memberContext(member, context))
      )
    );
  }

  #memberContext(
    member: InitializedMember,
    context: StrategyContext
  ): StrategyContext {
    const portfolio = member.portfolio(context.portfolio);
    return {
      market: context.market,
      portfolio,
      ...(context.venues === undefined ? {} : { venues: portfolio }),
    };
  }

  #tagOrders(memberId: string, orders: readonly Order[]): Order[] {
    return orders.map((order) => ({
      ...order,
      memberId:
        order.memberId === memberId ||
        order.memberId?.startsWith(`${memberId}/`)
          ? order.memberId
          : memberId,
    }));
  }

  #memberNamespace(memberId: string, portfolio: PortfolioView): string {
    return portfolio instanceof MemberPortfolioView
      ? `${portfolio.namespace}/${memberId}`
      : memberId;
  }

  #memberEquity(
    namespace: string,
    initialCapital: FixedPointDecimal,
    portfolio: PortfolioView,
    prices: ReadonlyMap<AssetSymbol, FixedPointDecimal>
  ): FixedPointDecimal {
    let unrealized = 0n;
    for (const position of portfolio.positions()) {
      if (
        position.memberId !== namespace &&
        !position.memberId?.startsWith(`${namespace}/`)
      ) {
        continue;
      }
      const price = prices.get(position.asset);
      if (price === undefined) continue;
      const marketValue =
        (position.size.toStroops() * price.toStroops()) / STROOPS_PER_UNIT;
      unrealized += marketValue - position.basis.toStroops();
    }
    const realized =
      portfolio.memberRealized?.(namespace) ??
      FixedPointDecimal.fromStroops(0n);
    return FixedPointDecimal.fromStroops(
      initialCapital.toStroops() + unrealized + realized.toStroops()
    );
  }
}

export * from "./backtest-runner";
export * from "./dependency-cascade";
export * from "./drift-rebalancer";

class MemberPortfolioView implements PortfolioView, VenuePortfolioView {
  readonly #portfolio: PortfolioView;
  readonly namespace: string;

  constructor(portfolio: PortfolioView, memberId: string) {
    if (portfolio instanceof MemberPortfolioView) {
      this.#portfolio = portfolio.#portfolio;
      this.namespace = `${portfolio.namespace}/${memberId}`;
    } else {
      this.#portfolio = portfolio;
      this.namespace = memberId;
    }
  }

  get cash(): FixedPointDecimal {
    return this.#portfolio.cash;
  }

  getPosition(asset: AssetSymbol): PositionView | undefined {
    return this.positions().find((position) => position.asset === asset);
  }

  positions(): readonly PositionView[] {
    return this.#portfolio
      .positions()
      .filter((position) => position.memberId === this.namespace);
  }

  getVenuePosition(
    venueId: string,
    asset: AssetSymbol
  ): VenuePosition | undefined {
    return this.venues().find(
      (position) => position.venueId === venueId && position.asset === asset
    );
  }

  venues(): readonly VenuePosition[] {
    return (this.#portfolio.venues?.() ?? []).filter(
      (position) => position.memberId === this.namespace
    );
  }

  totalValue(
    prices: ReadonlyMap<AssetSymbol, FixedPointDecimal>
  ): FixedPointDecimal {
    return this.#portfolio.totalValue(prices);
  }

  memberRealized(memberId: string): FixedPointDecimal {
    return (
      this.#portfolio.memberRealized?.(memberId) ??
      FixedPointDecimal.fromStroops(0n)
    );
  }
}
