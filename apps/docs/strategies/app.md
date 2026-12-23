# Strategies app user guide

The Strategies app is a separate interface for exploring Meridian's strategy
simulation engine. **It is simulation-only:** it cannot connect a signer, sign
or submit transactions, or access live vault funds.

> **Current app status:** the app provides four navigation tabs: **Single Run**,
> **Run History**, **Comparison**, and **Opportunity Scanner**. Single Run has
> a scenario form and risk summary. The scanner runs the built-in strategy and
> regime matrix on deterministic synthetic data and ranks completed runs.
> Run History saves simulations locally, and Comparison compares selected
> saved runs.

## What the app does

The app is a frontend for the strategy engine in
[`@meridian/strategies`](https://github.com/drydocs/meridian/tree/main/packages/strategies).
The engine provides deterministic backtesting and report and risk-metric
utilities. The **Single Run** view exposes scenario configuration and execution,
then shows a summary of a completed run. Run History stores successful
simulations in the browser so they can be reopened or selected for comparison.

The header displays the strategy engine name and version. The **Simulation
only** notice describes the app's safety boundary. Use the tabs to switch
between the four views:

| Tab                     | Current behavior                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Single Run**          | Provides a scenario form, regime presets, a run control, a summary, and risk metrics after a successful simulation. |
| **Run History**         | Saves successful runs locally and supports reopening, deleting, clearing, and selecting runs to compare.            |
| **Comparison**          | Compares selected saved runs by final value, PnL, and maximum drawdown.                                             |
| **Opportunity Scanner** | Runs every supported built-in strategy across each built-in market regime, then ranks the deterministic results.    |

## Run the app locally

From the repository root, install the workspace dependencies if needed:

```bash
pnpm install
```

Start the app's Vite development server:

```bash
pnpm --filter @meridian/strategies-app dev
```

Open `http://localhost:3003` in your browser. The app uses port 3003 and
requires that port to be available.

Build the app and type-check its TypeScript:

```bash
pnpm --filter @meridian/strategies-app build
```

To serve the production build locally:

```bash
pnpm --filter @meridian/strategies-app preview
```

## Scenarios and regime presets

The **Single Run** form lets you configure and execute a simulation. The
engine's scenario schema describes the inputs represented by the form:

| Engine scenario field             | Meaning                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `window.start`, `window.end`      | UTC start and end instants for the run.                                      |
| `window.step`                     | ISO-8601 duration between simulation steps.                                  |
| `assets`                          | Non-empty list of uppercase asset symbols.                                   |
| `source.price`, `source.rate`     | Declared price and rate data sources.                                        |
| `startingCapital`                 | Positive fixed-point decimal string; it is not a floating-point JSON number. |
| `strategy.id`, `strategy.version` | Strategy identity and version.                                               |
| `strategy.params`                 | String-valued strategy parameters.                                           |
| `seed`                            | Non-empty string used to make seeded runs reproducible.                      |

The current schema is strict: unexpected keys are rejected. See the [scenario
and source guides](./delta-neutral.md) and the [self-repaying loan
guide](./self-repaying-loan.md) for engine-level strategy behavior.

The form includes synthetic `trending`, `ranging`, and `high-funding` regime
presets. Selecting a preset fills the scenario fields with that regime's
starting values; you can then edit the fields before running the simulation.

## Results, charts, and risk metrics

After a successful run, the app displays a summary with final value, total
interest, total funding, total fees, and strategy equity, followed by the
run's risk metrics. For the metric definitions and sign conventions, see the
[risk-metrics reference](#risk-metrics-reference).

### Value, PnL, cash, and positions

An engine backtest snapshot records portfolio value, cash, and open positions
at a simulation step. In a value series, each point is the portfolio value at
that time. A change in value is not by itself a complete explanation of
performance: inspect cash flows, fees, funding, and the positions alongside
it.

PnL is the change from an explicitly chosen starting value. For a run with
starting value `V₀` and value at step `t` of `Vₜ`, absolute PnL is `Vₜ - V₀`;
percentage PnL is `(Vₜ / V₀) - 1` when `V₀` is positive. These are interpretations of the engine values; the app does not currently
render a value chart.

Cash and position values describe different parts of the portfolio. Cash is
the uninvested balance; positions are holdings marked using the simulation's
prices. Consider both when evaluating total portfolio value.

### Risk-metrics reference

The engine's risk metrics use return and drawdown series. A return is
`value[t] / value[t - 1] - 1`. A drawdown is `value[t] / runningPeak[t] - 1`.
Returns can become positive during a recovery while drawdown remains negative
until the prior peak is regained.

| Metric                               | Engine convention                                                                                                                                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Maximum drawdown**                 | Worst peak-to-trough decline reported as a **non-negative loss magnitude**. A 2% decline is `0.02`, not `-0.02`.                                                                                                                                                                                |
| **Sharpe ratio**                     | Mean excess return divided by return standard deviation. `sharpeRatio` returns a per-period value; `annualizeSharpe` separately scales it by the square root of periods per year. A positive ratio means positive average excess return; a negative ratio means negative average excess return. |
| **Historical value at risk (VaR)**   | The selected lower-tail return is negated, so a **positive value means a loss**. A negative VaR means the selected tail observation is a gain. The engine's combined metric helper defaults to 95% confidence.                                                                                  |
| **Conditional value at risk (CVaR)** | Mean of the returns at or below the VaR threshold, negated like VaR, so a positive value is a loss. Never a smaller loss than VaR.                                                                                                                                                              |
| **Sortino ratio**                    | Excess mean over the downside deviation, which counts only returns below a minimum acceptable return (default 0). `null` from `computeRiskMetrics` when no return falls below it.                                                                                                               |
| **Calmar ratio**                     | Arithmetically annualized mean return divided by the maximum drawdown. `null` from `computeRiskMetrics` when the drawdown is zero.                                                                                                                                                              |

The Sharpe calculation defaults to population variance and a zero per-period
risk-free rate. It needs at least two returns and a non-zero variance. VaR
requires a non-empty return series and a confidence level strictly between zero
and one.

For the metric implementations and edge cases, see the engine's
[`risk-metrics.ts`](https://github.com/drydocs/meridian/blob/main/packages/strategies/src/risk-metrics.ts).

## Run history and comparison

**Run History** stores successful scenarios and results in browser storage.
You can reopen a run in **Single Run**, delete an individual record, or clear
the history. **Comparison** shows the selected saved runs side by side with
final value, PnL, and maximum drawdown. Comparisons do not normalize values
across assets, currencies, time windows, or simulation assumptions, so treat
unlike runs as not directly comparable.

Opening the scanner is independent of saved run history; scanner results are
not saved or added to the comparison selection.

## Opportunity scanner

The **Opportunity Scanner** runs each strategy the app can configure
(`buy-and-hold` and `delta-neutral`) against the engine's `trending`, `ranging`,
and `high-funding` regimes. Each run uses the engine's seeded regime scenario
and deterministic synthetic price feed, with no live data or signing path. The
default seed is `meridian-opportunity-scanner-v1`, with the regime appended to
keep strategies on the same price path. The scan is deliberately small enough
to run synchronously on the main thread.

Results are ranked by **score = return / maximum drawdown**, where return is
the change from starting capital divided by starting capital and maximum
drawdown is the non-negative loss magnitude. A positive return with zero
drawdown scores positive infinity; a zero return with zero drawdown scores
zero, and a loss with zero drawdown scores negative infinity. Ties are resolved
by higher final value, strategy ID, then regime. The scanner shows the score
and its inputs alongside final value, PnL, return, maximum drawdown, annualized
Sharpe, 95% VaR, fees, and run length.

Regime, strategy, and minimum-step filters only hide existing results; they do
not rerun or alter simulations. If no completed result matches the filters,
the scanner explains how to adjust them.

## Simulation-only boundary

The app is separate from Meridian's live vault interface. It does not connect
to a wallet or signer, sign or submit a transaction, call a live vault, or
manage deposits. Its results are simulations from the strategy engine, not
offers, guarantees, or records of live execution.

For engine behavior, see the [delta-neutral strategy](./delta-neutral.md),
[self-repaying loan strategy](./self-repaying-loan.md), and
[strategy composition](./composition.md) guides.
