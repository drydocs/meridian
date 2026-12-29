import { Decimal } from "./decimal";
import {
  type SelfRepayingLoanConfig,
  parseSelfRepayingLoanConfig,
  type RawSelfRepayingLoanConfig,
} from "./config";
import { LiquidationParameterModel } from "./models/liquidation-parameter";
import {
  LifecycleOrderError,
  type Order,
  type Strategy,
  type StrategyContext,
  type StrategyInitParams,
} from "./strategy";
import { FixedPointDecimal, type AssetSymbol } from "./types";

export type StrategyOrderType =
  | "supply_collateral"
  | "borrow"
  | "deploy_yield"
  | "harvest_yield"
  | "repay_debt"
  | "withdraw_yield"
  | "withdraw_collateral";

export interface StrategyOrder {
  readonly type: StrategyOrderType;
  readonly asset: string;
  readonly amount: Decimal;
  readonly target?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface SelfRepayingLoanState {
  readonly collateralAsset: string;
  readonly collateralAmount: Decimal;
  readonly collateralPrice: Decimal;
  readonly borrowAsset: string;
  readonly borrowAssetPrice: Decimal;
  readonly debtAmount: Decimal;
  readonly yieldSource: string;
  readonly yieldDeployedPrincipal: Decimal;
  readonly totalYieldAmortized: Decimal;
  readonly totalInterestAccrued: Decimal;
  readonly isOpen: boolean;
  readonly isClosed: boolean;
}

export interface OpenLoanParams {
  readonly collateralAmount: Decimal;
  readonly collateralPrice: Decimal;
  readonly borrowAssetPrice?: Decimal | undefined;
}

export interface AmortizeStepParams {
  readonly state: SelfRepayingLoanState;
  readonly yieldAccrued: Decimal;
  readonly borrowInterestRatePeriod?: Decimal | undefined;
  readonly collateralPrice?: Decimal | undefined;
}

export interface CloseLoanParams {
  readonly state: SelfRepayingLoanState;
  readonly collateralPrice?: Decimal | undefined;
  /** Cash the borrower brings to cover a debt the deployed yield cannot repay. */
  readonly additionalRepayment?: Decimal | undefined;
}

export interface StrategyStepResult {
  readonly nextState: SelfRepayingLoanState;
  readonly orders: StrategyOrder[];
}

type LoanLifecyclePhase = "new" | "ready" | "stepped" | "rebalanced" | "closed";

/**
 * Flagship Self-Repaying Loan Strategy Core (Issue 886).
 *
 * Implements `Strategy<SelfRepayingLoanConfig>` so it runs through `runBacktest`
 * and the strategy registry, while retaining the pure step helpers (`open`,
 * `amortize`, `close(CloseLoanParams)`) for direct unit/invariant testing.
 *
 * Lifecycle mapped onto `Strategy` hooks:
 * 1. `init`: validate config and starting capital; prepare the loan to open.
 * 2. `step`: open on first tick, accrue borrow interest on subsequent ticks, and track LTV/health.
 * 3. `rebalance`: emit opening, amortization, and deleverage `Order` values.
 * 4. `close`: unwind the loan position and emit closing `Order` values.
 */
export class SelfRepayingLoanStrategy
  implements Strategy<SelfRepayingLoanConfig>
{
  readonly name = "self-repaying-loan";
  config!: SelfRepayingLoanConfig;
  liquidationModel!: LiquidationParameterModel;

  #phase: LoanLifecyclePhase = "new";
  #startingCapital: FixedPointDecimal | null = null;
  #loanState: SelfRepayingLoanState | null = null;
  #pendingOpenOrder = false;
  #lastHealthFactor: Decimal | undefined = undefined;
  #lastLtv: Decimal | undefined = undefined;

  constructor(config?: RawSelfRepayingLoanConfig) {
    if (config !== undefined) {
      this.config = parseSelfRepayingLoanConfig(config);
      this.liquidationModel = new LiquidationParameterModel(
        this.config.openingLoanToValue,
        this.config.liquidationThreshold,
        this.config.liquidationPenalty
      );
    }
  }

  get state(): SelfRepayingLoanState | null {
    return this.#loanState;
  }

  get lastHealthFactor(): Decimal | undefined {
    return this.#lastHealthFactor;
  }

  get lastLtv(): Decimal | undefined {
    return this.#lastLtv;
  }

  init(params: StrategyInitParams<SelfRepayingLoanConfig>): void {
    if (this.#phase !== "new") {
      throw new LifecycleOrderError(
        `init() is not allowed in phase "${this.#phase}"`
      );
    }
    if (params.startingCapital.toStroops() <= 0n) {
      throw new RangeError("Starting capital must be strictly positive");
    }

    this.config = parseSelfRepayingLoanConfig(params.config);
    this.liquidationModel = new LiquidationParameterModel(
      this.config.openingLoanToValue,
      this.config.liquidationThreshold,
      this.config.liquidationPenalty
    );
    this.#startingCapital = params.startingCapital;
    this.#loanState = null;
    this.#pendingOpenOrder = false;
    this.#lastHealthFactor = undefined;
    this.#lastLtv = undefined;
    this.#phase = "ready";
  }

  step(context: StrategyContext): void {
    if (this.#phase !== "ready" && this.#phase !== "rebalanced") {
      throw new LifecycleOrderError(
        `step() is not allowed in phase "${this.#phase}"`
      );
    }

    const collateralAsset = this.config.collateralAsset as AssetSymbol;
    const borrowAsset = this.config.borrowAsset as AssetSymbol;

    const rawCollateralPrice = context.market.prices.get(collateralAsset);
    if (!rawCollateralPrice || rawCollateralPrice.toStroops() <= 0n) {
      throw new RangeError(
        `Collateral price for ${collateralAsset} must be strictly positive`
      );
    }
    const collateralPrice = Decimal.fromStroops(rawCollateralPrice.toStroops());

    const rawBorrowPrice = context.market.prices.get(borrowAsset);
    if (rawBorrowPrice !== undefined && rawBorrowPrice.toStroops() <= 0n) {
      throw new RangeError(
        `Borrow asset price for ${borrowAsset} must be strictly positive`
      );
    }
    const borrowPrice =
      rawBorrowPrice !== undefined
        ? Decimal.fromStroops(rawBorrowPrice.toStroops())
        : Decimal.one();

    if (this.#loanState === null) {
      const collateralAmount =
        this.config.initialCollateralAmount ??
        Decimal.fromStroops(this.#startingCapital!.toStroops()).div(
          collateralPrice
        );
      const opened = this.open({
        collateralAmount,
        collateralPrice,
        borrowAssetPrice: borrowPrice,
      });
      this.#loanState = opened.nextState;
      this.#pendingOpenOrder = true;
    } else if (this.#loanState.isOpen && !this.#loanState.isClosed) {
      const rate =
        this.config.borrowRate.mode === "fixed"
          ? this.config.borrowRate.fixedRate
          : this.config.borrowRate.baseRate;
      const interestAccrued = this.#loanState.debtAmount.mul(rate);
      this.#loanState = {
        ...this.#loanState,
        collateralPrice,
        borrowAssetPrice: borrowPrice,
        debtAmount: this.#loanState.debtAmount.add(interestAccrued),
        totalInterestAccrued:
          this.#loanState.totalInterestAccrued.add(interestAccrued),
      };
    }

    this.#lastLtv = this.computeCurrentLtv(this.#loanState);
    this.#lastHealthFactor = this.computeHealthFactor(this.#loanState);
    this.#phase = "stepped";
  }

  rebalance(context: StrategyContext): readonly Order[] {
    if (this.#phase !== "stepped") {
      throw new LifecycleOrderError(
        `rebalance() is not allowed in phase "${this.#phase}"`
      );
    }

    const orders: Order[] = [];
    const collateralAsset = this.config.collateralAsset as AssetSymbol;
    const borrowAsset = this.config.borrowAsset as AssetSymbol;

    if (this.#pendingOpenOrder && this.#loanState) {
      const size = FixedPointDecimal.fromStroops(
        this.#loanState.collateralAmount.toStroops()
      );
      if (size.toStroops() > 0n) {
        orders.push({
          asset: collateralAsset,
          size,
          reason: "open: supply collateral",
        });
      }
      this.#pendingOpenOrder = false;
      this.#phase = "rebalanced";
      return orders;
    }

    if (this.#loanState && this.#loanState.isOpen && !this.#loanState.isClosed) {
      // 1. Amortize debt from any accrued venue yield
      const venuePos = context.venues?.getVenuePosition(
        this.config.yieldSource,
        borrowAsset
      );
      if (
        venuePos &&
        venuePos.accruedYield.toStroops() > 0n &&
        this.#loanState.debtAmount.gt(Decimal.zero())
      ) {
        const yieldAccrued = Decimal.fromStroops(
          venuePos.accruedYield.toStroops()
        );
        const repayAmount = yieldAccrued.gte(this.#loanState.debtAmount)
          ? this.#loanState.debtAmount
          : yieldAccrued;
        this.#loanState = {
          ...this.#loanState,
          debtAmount: this.#loanState.debtAmount.sub(repayAmount),
          totalYieldAmortized:
            this.#loanState.totalYieldAmortized.add(repayAmount),
        };
        this.#lastLtv = this.computeCurrentLtv(this.#loanState);
        this.#lastHealthFactor = this.computeHealthFactor(this.#loanState);
      }

      // 2. Deleverage when LTV reaches or exceeds (liquidationThreshold - deleverageBuffer)
      const triggerLtv = this.config.liquidationThreshold.sub(
        this.config.deleverageBuffer
      );
      const currentLtv = this.computeCurrentLtv(this.#loanState);
      if (
        currentLtv !== undefined &&
        currentLtv.gte(triggerLtv) &&
        this.#loanState.debtAmount.gt(Decimal.zero())
      ) {
        const collVal = this.#loanState.collateralAmount.mul(
          this.#loanState.collateralPrice
        );
        const debtVal = this.#loanState.debtAmount.mul(
          this.#loanState.borrowAssetPrice
        );
        const targetLtv = this.config.deleverageTargetLtv;
        const numerator = debtVal.sub(targetLtv.mul(collVal));
        const denominator = this.#loanState.collateralPrice.mul(
          Decimal.one().sub(targetLtv)
        );

        if (numerator.gt(Decimal.zero()) && denominator.gt(Decimal.zero())) {
          let deltaC = numerator.div(denominator);
          const maxForDebt = debtVal.div(this.#loanState.collateralPrice);
          if (deltaC.gt(maxForDebt)) {
            deltaC = maxForDebt;
          }
          if (deltaC.gt(this.#loanState.collateralAmount)) {
            deltaC = this.#loanState.collateralAmount;
          }

          const sellStroops = deltaC.toStroops();
          if (sellStroops > 0n) {
            const repaidDebt = deltaC
              .mul(this.#loanState.collateralPrice)
              .div(this.#loanState.borrowAssetPrice);
            const nextDebt = repaidDebt.gte(this.#loanState.debtAmount)
              ? Decimal.zero()
              : this.#loanState.debtAmount.sub(repaidDebt);
            const nextCollateral = deltaC.gte(this.#loanState.collateralAmount)
              ? Decimal.zero()
              : this.#loanState.collateralAmount.sub(deltaC);

            this.#loanState = {
              ...this.#loanState,
              collateralAmount: nextCollateral,
              debtAmount: nextDebt,
            };
            this.#lastLtv = this.computeCurrentLtv(this.#loanState);
            this.#lastHealthFactor = this.computeHealthFactor(this.#loanState);

            orders.push({
              asset: collateralAsset,
              size: FixedPointDecimal.fromStroops(-sellStroops),
              reason: "deleverage: reduce LTV to target",
            });
          }
        }
      }
    }

    this.#phase = "rebalanced";
    return orders;
  }

  /**
   * Opens a new self-repaying loan position.
   * Calculates maximum borrow amount respecting opening loan-to-value (LTV) target,
   * generates supply, borrow, and deploy orders.
   */
  open(params: OpenLoanParams): StrategyStepResult {
    if (params.collateralAmount.lte(Decimal.zero())) {
      throw new RangeError(
        "Collateral amount must be strictly positive to open a loan"
      );
    }
    if (params.collateralPrice.lte(Decimal.zero())) {
      throw new RangeError("Collateral price must be strictly positive");
    }

    const borrowPrice = params.borrowAssetPrice ?? Decimal.one();
    if (borrowPrice.lte(Decimal.zero())) {
      throw new RangeError("Borrow asset price must be strictly positive");
    }

    const collateralValue = params.collateralAmount.mul(params.collateralPrice);
    const maxBorrowValue = collateralValue.mul(this.config.openingLoanToValue);
    const borrowAmount = maxBorrowValue.div(borrowPrice);

    if (borrowAmount.isZero()) {
      throw new RangeError(
        "Borrow amount calculated to zero from given collateral"
      );
    }

    const orders: StrategyOrder[] = [
      {
        type: "supply_collateral",
        asset: this.config.collateralAsset,
        amount: params.collateralAmount,
      },
      {
        type: "borrow",
        asset: this.config.borrowAsset,
        amount: borrowAmount,
      },
      {
        type: "deploy_yield",
        asset: this.config.borrowAsset,
        amount: borrowAmount,
        target: this.config.yieldSource,
      },
    ];

    const nextState: SelfRepayingLoanState = {
      collateralAsset: this.config.collateralAsset,
      collateralAmount: params.collateralAmount,
      collateralPrice: params.collateralPrice,
      borrowAsset: this.config.borrowAsset,
      borrowAssetPrice: borrowPrice,
      debtAmount: borrowAmount,
      yieldSource: this.config.yieldSource,
      yieldDeployedPrincipal: borrowAmount,
      totalYieldAmortized: Decimal.zero(),
      totalInterestAccrued: Decimal.zero(),
      isOpen: true,
      isClosed: false,
    };

    return { nextState, orders };
  }

  /**
   * Executes a periodic amortization step:
   * 1. Applies period borrow interest to outstanding debt, at
   *    `borrowInterestRatePeriod` when given, otherwise at the configured
   *    fixed rate. A variable-rate config requires `borrowInterestRatePeriod`.
   * 2. Routes accrued yield from yield source to repay debt.
   * 3. Emits harvest_yield and repay_debt orders.
   */
  amortize(params: AmortizeStepParams): StrategyStepResult {
    if (!params.state.isOpen || params.state.isClosed) {
      throw new Error("Cannot amortize a closed or uninitialized loan");
    }

    const orders: StrategyOrder[] = [];
    const currentPrice = params.collateralPrice ?? params.state.collateralPrice;

    if (currentPrice.lte(Decimal.zero())) {
      throw new RangeError("Collateral price must be strictly positive");
    }
    if (params.yieldAccrued.isNegative()) {
      throw new RangeError(
        `Yield accrued cannot be negative, got ${params.yieldAccrued.toString()}`
      );
    }
    // Resolved after the input checks so a bad price or yield is reported as
    // such even on a variable-rate loan that was given no rate.
    const interestRate =
      params.borrowInterestRatePeriod ?? this.configuredPeriodRate();
    if (interestRate.isNegative()) {
      throw new RangeError(
        `Borrow interest rate cannot be negative, got ${interestRate.toString()}`
      );
    }

    // 1. Accrue borrow interest on current debt
    const interestAccrued = params.state.debtAmount.mul(interestRate);
    const debtWithInterest = params.state.debtAmount.add(interestAccrued);

    let repayAmount = Decimal.zero();
    let remainingDebt = debtWithInterest;

    if (
      params.yieldAccrued.gt(Decimal.zero()) &&
      debtWithInterest.gt(Decimal.zero())
    ) {
      if (params.yieldAccrued.gte(debtWithInterest)) {
        repayAmount = debtWithInterest;
        remainingDebt = Decimal.zero();
      } else {
        repayAmount = params.yieldAccrued;
        remainingDebt = debtWithInterest.sub(params.yieldAccrued);
      }

      orders.push(
        {
          type: "harvest_yield",
          asset: this.config.borrowAsset,
          amount: repayAmount,
          target: this.config.yieldSource,
        },
        {
          type: "repay_debt",
          asset: this.config.borrowAsset,
          amount: repayAmount,
        }
      );
    }

    const nextState: SelfRepayingLoanState = {
      ...params.state,
      collateralPrice: currentPrice,
      debtAmount: remainingDebt,
      totalYieldAmortized: params.state.totalYieldAmortized.add(repayAmount),
      totalInterestAccrued:
        params.state.totalInterestAccrued.add(interestAccrued),
    };

    return { nextState, orders };
  }

  private configuredPeriodRate(): Decimal {
    const borrowRate = this.config.borrowRate;
    if (borrowRate.mode === "fixed") {
      return borrowRate.fixedRate;
    }
    throw new Error(
      "A variable borrow rate needs pool utilization to evaluate; pass borrowInterestRatePeriod to amortize"
    );
  }

  /**
   * Closes the loan position.
   *
   * When called with a `StrategyContext` (by `runBacktest` / `StrategyLifecycle`),
   * unwinds the open portfolio position and returns shared `Order` values.
   *
   * When called with `CloseLoanParams`, performs the pure state transition:
   * 1. Unwinds deployed yield position (`withdraw_yield`).
   * 2. Repays any residual debt balance (`repay_debt`).
   * 3. Withdraws supplied collateral (`withdraw_collateral`).
   */
  close(context: StrategyContext): readonly Order[];
  close(params: CloseLoanParams): StrategyStepResult;
  close(
    arg: StrategyContext | CloseLoanParams
  ): readonly Order[] | StrategyStepResult {
    if ("market" in arg && "portfolio" in arg) {
      if (this.#phase !== "ready" && this.#phase !== "rebalanced") {
        throw new LifecycleOrderError(
          `close() is not allowed in phase "${this.#phase}"`
        );
      }
      const orders: Order[] = [];
      const collateralAsset = this.config.collateralAsset as AssetSymbol;
      const position = arg.portfolio.getPosition(collateralAsset);
      if (position && position.size.toStroops() !== 0n) {
        orders.push({
          asset: collateralAsset,
          size: FixedPointDecimal.fromStroops(-position.size.toStroops()),
          reason: "close: unwind loan",
        });
      }
      if (this.#loanState && this.#loanState.isOpen) {
        this.#loanState = {
          ...this.#loanState,
          collateralAmount: Decimal.zero(),
          debtAmount: Decimal.zero(),
          yieldDeployedPrincipal: Decimal.zero(),
          isOpen: false,
          isClosed: true,
        };
        this.#lastLtv = Decimal.zero();
        this.#lastHealthFactor = undefined;
      }
      this.#phase = "closed";
      return orders;
    }

    const params = arg;
    if (!params.state.isOpen || params.state.isClosed) {
      throw new Error("Cannot close an uninitialized or already closed loan");
    }

    const additionalRepayment = params.additionalRepayment ?? Decimal.zero();
    if (additionalRepayment.isNegative()) {
      throw new RangeError("Additional repayment cannot be negative");
    }

    const repayableFunds =
      params.state.yieldDeployedPrincipal.add(additionalRepayment);
    if (repayableFunds.lt(params.state.debtAmount)) {
      throw new RangeError(
        `Cannot close: debt ${params.state.debtAmount.toString()} exceeds repayable funds ${repayableFunds.toString()} by ${params.state.debtAmount.sub(repayableFunds).toString()}`
      );
    }

    const orders: StrategyOrder[] = [];

    // 1. Withdraw deployed yield principal
    if (params.state.yieldDeployedPrincipal.gt(Decimal.zero())) {
      orders.push({
        type: "withdraw_yield",
        asset: this.config.borrowAsset,
        amount: params.state.yieldDeployedPrincipal,
        target: this.config.yieldSource,
      });
    }

    // 2. Repay residual debt if any
    if (params.state.debtAmount.gt(Decimal.zero())) {
      orders.push({
        type: "repay_debt",
        asset: this.config.borrowAsset,
        amount: params.state.debtAmount,
      });
    }

    // 3. Withdraw original collateral
    if (params.state.collateralAmount.gt(Decimal.zero())) {
      orders.push({
        type: "withdraw_collateral",
        asset: this.config.collateralAsset,
        amount: params.state.collateralAmount,
      });
    }

    const nextState: SelfRepayingLoanState = {
      ...params.state,
      collateralAmount: Decimal.zero(),
      debtAmount: Decimal.zero(),
      yieldDeployedPrincipal: Decimal.zero(),
      isOpen: false,
      isClosed: true,
    };

    return { nextState, orders };
  }

  /**
   * Computes current Loan-to-Value (LTV) for a given loan state:
   * LTV = (Debt * BorrowPrice) / (Collateral * CollateralPrice)
   *
   * Returns `undefined` when collateral value is zero while debt remains, since
   * no finite ratio describes that state.
   */
  computeCurrentLtv(state: SelfRepayingLoanState): Decimal | undefined {
    const collateralVal = state.collateralAmount.mul(state.collateralPrice);
    if (collateralVal.isZero()) {
      return state.debtAmount.isZero() ? Decimal.zero() : undefined;
    }
    const debtVal = state.debtAmount.mul(state.borrowAssetPrice);
    return debtVal.div(collateralVal);
  }

  /**
   * Computes current Health Factor for a given loan state:
   * HF = (Collateral * CollateralPrice * LiquidationThreshold) / (Debt * BorrowPrice)
   */
  computeHealthFactor(state: SelfRepayingLoanState): Decimal | undefined {
    if (state.debtAmount.isZero()) {
      return undefined;
    }
    const collateralVal = state.collateralAmount.mul(state.collateralPrice);
    const debtVal = state.debtAmount.mul(state.borrowAssetPrice);
    return this.liquidationModel.computeHealthFactor(collateralVal, debtVal);
  }
}
