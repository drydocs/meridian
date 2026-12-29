import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import {
  MARKET_REGIMES,
  PRICE_SOURCES,
  RATE_SOURCES,
  parseScenario,
  scenarioClock,
} from "@meridian/strategies";
import type { MarketRegime } from "@meridian/strategies";
import {
  STRATEGY_PARAM_FIELDS,
  checkAllocationSum,
  defaultFormValues,
  defaultMember,
  defaultParams,
  hasParamFields,
  parseAssetList,
  presetValues,
  registeredStrategyIds,
  registeredVersion,
  scenarioStrategyLabel,
  toScenarioInput,
  toSyntheticMarket,
} from "../lib/scenario-form";
import type {
  CompositionMemberFormValues,
  ScenarioFormValues,
  ScenarioMode,
} from "../lib/scenario-form";
import { formatDecimal } from "../lib/format";
import { startScenarioRun } from "../lib/run-client";
import type { StartedScenarioRun } from "../lib/run-client";
import { runRiskMetrics } from "../lib/risk-series";
import { RiskMetricsPanel } from "../components/RiskMetricsPanel";
import { RunChartsPanel } from "../components/RunCharts";
import type { ScenarioRun, ScenarioRunError } from "../lib/scenario-run";

export interface SingleRunViewProps {
  /**
   * The run to summarise. When omitted the view keeps its own latest run, so
   * it also works without a parent holding the state.
   */
  readonly latestRun?: ScenarioRun | null;
  /** Called with every successful run, before the summary renders. */
  readonly onRunComplete?: (run: ScenarioRun) => void;
  /**
   * Called when a submission fails, so a parent holding `latestRun` can drop
   * the previous run instead of showing it next to the error.
   */
  readonly onRunCleared?: () => void;
}

type TextField =
  | "windowStart"
  | "windowEnd"
  | "windowStep"
  | "assets"
  | "priceSource"
  | "rateSource"
  | "startingCapital"
  | "seed"
  | "strategyVersion"
  | "paramsText"
  | "cashRateAnnual";

const ERROR_TITLES: Record<ScenarioRunError["kind"], string> = {
  validation: "Scenario is invalid",
  "unknown-strategy": "Unknown strategy",
  "strategy-params": "Invalid strategy params",
  source: "Source data unavailable",
  execution: "Run failed",
};

function fieldErrors(error: ScenarioRunError | null): Record<string, string> {
  if (error === null) return {};
  if (error.kind === "validation") return { ...error.fields };
  if (error.kind === "strategy-params") {
    return { [`strategy.params.${error.param}`]: error.message };
  }
  return {};
}

function errorFor(
  errors: Record<string, string>,
  path: string
): string | undefined {
  const messages = Object.entries(errors)
    .filter(([key]) => key === path || key.startsWith(`${path}.`))
    .map(([, message]) => message);
  return messages.length > 0 ? messages.join("; ") : undefined;
}

interface FieldProps {
  readonly label: string;
  readonly path: string;
  readonly error: string | undefined;
  readonly hint?: string;
  readonly wide?: boolean;
  readonly children: (props: {
    id: string;
    "aria-invalid": boolean;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}

function Field({ label, path, error, hint, wide, children }: FieldProps) {
  const id = useId();
  const describedBy =
    [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
      .filter((value) => value !== null)
      .join(" ") || undefined;
  return (
    <div className={`field ${wide ? "field--wide" : ""}`}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {children({
        id,
        "aria-invalid": error !== undefined,
        "aria-describedby": describedBy,
      })}
      {hint && (
        <span className="field__hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {error && (
        <span
          className="field__error"
          id={`${id}-error`}
          data-testid={`field-error-${path}`}
        >
          {error}
        </span>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}) {
  return (
    <div className="metric">
      <span className="metric__label">{label}</span>
      <span className="metric__value" data-testid={testId}>
        {formatDecimal(value)}
      </span>
    </div>
  );
}

function estimateStepCount(input: unknown): number | null {
  try {
    const scenario = parseScenario(input);
    return scenarioClock(scenario).stepCount;
  } catch {
    return null;
  }
}

export function SingleRunView({
  latestRun,
  onRunComplete,
  onRunCleared,
}: SingleRunViewProps = {}) {
  const [values, setValues] = useState<ScenarioFormValues>(defaultFormValues);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState<ScenarioRunError | null>(null);
  const [ownRun, setOwnRun] = useState<ScenarioRun | null>(null);
  const activeRunRef = useRef<StartedScenarioRun | null>(null);
  const run = latestRun !== undefined ? latestRun : ownRun;
  const riskMetrics = useMemo(() => run && runRiskMetrics(run), [run]);
  const strategyIds = registeredStrategyIds();
  const errors = fieldErrors(error);

  useEffect(() => {
    return () => {
      activeRunRef.current?.cancel();
      activeRunRef.current = null;
    };
  }, []);

  const setField =
    (field: TextField) =>
    (
      event: ChangeEvent<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >
    ) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
    };

  const setParam = (key: string) => (event: ChangeEvent<HTMLInputElement>) => {
    const { value } = event.target;
    setValues((current) => ({
      ...current,
      params: { ...current.params, [key]: value },
    }));
  };

  const selectStrategy = (event: ChangeEvent<HTMLSelectElement>) => {
    const strategyId = event.target.value;
    setValues((current) => ({
      ...current,
      strategyId,
      strategyVersion: registeredVersion(strategyId) ?? "",
      params: defaultParams(
        strategyId,
        current.regime,
        parseAssetList(current.assets)[0] ?? ""
      ),
      paramsText: "",
    }));
  };

  const selectRegime = (event: ChangeEvent<HTMLSelectElement>) => {
    const regime = event.target.value as MarketRegime;
    setValues((current) => presetValues(regime, current.strategyId));
  };

  // A failed submission invalidates the previous run: the form no longer
  // describes it, so it must not stay on screen next to the error.
  const fail = (failure: ScenarioRunError) => {
    setError(failure);
    setOwnRun(null);
    onRunCleared?.();
  };

  const handleCancel = () => {
    activeRunRef.current?.cancel();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const input = toScenarioInput(values);
    const market = toSyntheticMarket(values);
    const stepCount = estimateStepCount(input);

    setRunning(true);
    setError(null);
    setStatusMessage(
      stepCount !== null ? `Running ${stepCount} steps` : "Running scenario"
    );

    const started = startScenarioRun(input, market);
    activeRunRef.current = started;
    try {
      const outcome = await started.promise;
      if (activeRunRef.current === started) {
        activeRunRef.current = null;
      }
      if (outcome.ok) {
        setOwnRun(outcome.run);
        onRunComplete?.(outcome.run);
        setStatusMessage("Run finished");
      } else if (outcome.cancelled) {
        setStatusMessage("Run cancelled");
      } else {
        setStatusMessage("");
        fail(outcome.error);
      }
    } catch (caught) {
      if (activeRunRef.current === started) {
        activeRunRef.current = null;
      }
      setStatusMessage("");
      fail({
        kind: "execution",
        message: caught instanceof Error ? caught.message : String(caught),
      });
    } finally {
      setRunning(false);
    }
  };

  const textInput = (
    field: TextField,
    path: string,
    label: string,
    options: { hint?: string; mono?: boolean } = {}
  ) => (
    <Field
      label={label}
      path={path}
      error={errorFor(errors, path)}
      {...(options.hint ? { hint: options.hint } : {})}
    >
      {(props) => (
        <input
          {...props}
          className={`field__control ${options.mono === false ? "" : "field__control--mono"}`}
          value={values[field]}
          onChange={setField(field)}
          data-testid={`input-${field}`}
        />
      )}
    </Field>
  );

  const sourceSelect = (
    field: "priceSource" | "rateSource",
    path: string,
    label: string,
    choices: readonly string[]
  ) => (
    <Field label={label} path={path} error={errorFor(errors, path)}>
      {(props) => (
        <select
          {...props}
          className="field__control"
          value={values[field]}
          onChange={setField(field)}
          data-testid={`input-${field}`}
        >
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  const paramFields = STRATEGY_PARAM_FIELDS[values.strategyId] ?? [];

  return (
    <div className="view" data-testid="view-single-run">
      <div className="view__header">
        <h2 className="view__title">Single Run</h2>
        <p className="view__description">
          Configure strategy parameters and scenario models to simulate a single
          execution path.
        </p>
      </div>

      <form
        className="panel scenario-form"
        onSubmit={handleSubmit}
        noValidate
        aria-label="Scenario"
        data-testid="scenario-form"
      >
        <fieldset className="scenario-form__group">
          <legend className="scenario-form__legend">Market</legend>
          <div className="form-grid">
            <Field
              label="Regime preset"
              path="market.regime"
              error={undefined}
              hint="Resets the fields below to the engine's regime scenario."
            >
              {(props) => (
                <select
                  {...props}
                  className="field__control"
                  value={values.regime}
                  onChange={selectRegime}
                  data-testid="input-regime"
                >
                  {MARKET_REGIMES.map((regime) => (
                    <option key={regime} value={regime}>
                      {regime}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {textInput(
              "cashRateAnnual",
              "market.cashRateAnnual",
              "Cash rate (annual)",
              {
                hint: "Decimal fraction recorded for the rate source, e.g. 0.05.",
              }
            )}
          </div>
        </fieldset>

        <fieldset className="scenario-form__group">
          <legend className="scenario-form__legend">Window</legend>
          <div className="form-grid">
            {textInput("windowStart", "window.start", "Start (UTC)")}
            {textInput("windowEnd", "window.end", "End (UTC)")}
            {textInput("windowStep", "window.step", "Step", {
              hint: "ISO-8601 duration, e.g. PT1H or P1D.",
            })}
          </div>
        </fieldset>

        <fieldset className="scenario-form__group">
          <legend className="scenario-form__legend">Assets and sources</legend>
          <div className="form-grid">
            {textInput("assets", "assets", "Assets", {
              hint: "Comma-separated symbols, e.g. USDC, EURC.",
            })}
            {sourceSelect(
              "priceSource",
              "source.price",
              "Price source",
              PRICE_SOURCES
            )}
            {sourceSelect(
              "rateSource",
              "source.rate",
              "Rate source",
              RATE_SOURCES
            )}
          </div>
          <p className="scenario-form__note">
            Prices and rates are a seeded synthetic recording served under the
            selected sources. No network request is made.
          </p>
        </fieldset>

        <fieldset className="scenario-form__group">
          <legend className="scenario-form__legend">Capital and seed</legend>
          <div className="form-grid">
            {textInput(
              "startingCapital",
              "startingCapital",
              "Starting capital"
            )}
            {textInput("seed", "seed", "Seed")}
          </div>
        </fieldset>

        <fieldset className="scenario-form__group">
          <legend className="scenario-form__legend">Strategy</legend>
          <div className="form-grid">
            <Field label="Mode" path="mode" error={undefined} wide>
              {(props) => (
                <select
                  {...props}
                  className="field__control"
                  value={values.mode}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      mode: event.target.value as ScenarioMode,
                    }))
                  }
                  data-testid="input-mode"
                >
                  <option value="single">Single strategy</option>
                  <option value="composition">Composed strategies</option>
                </select>
              )}
            </Field>
          </div>
          {values.mode === "single" ? (
            <div className="form-grid">
              <Field
                label="Strategy"
                path="strategy.id"
                error={errorFor(errors, "strategy.id")}
              >
                {(props) => (
                  <select
                    {...props}
                    className="field__control"
                    value={values.strategyId}
                    onChange={selectStrategy}
                    data-testid="input-strategyId"
                  >
                    {strategyIds.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {textInput("strategyVersion", "strategy.version", "Version")}
              {hasParamFields(values.strategyId) ? (
                paramFields.map((param) => (
                  <Field
                    key={param.key}
                    label={param.label}
                    path={`strategy.params.${param.key}`}
                    error={errorFor(errors, `strategy.params.${param.key}`)}
                    hint={param.hint}
                  >
                    {(props) => (
                      <input
                        {...props}
                        className="field__control field__control--mono"
                        value={values.params[param.key] ?? ""}
                        onChange={setParam(param.key)}
                        data-testid={`input-param-${param.key}`}
                      />
                    )}
                  </Field>
                ))
              ) : (
                <Field
                  label="Params"
                  path="strategy.params"
                  error={errorFor(errors, "strategy.params")}
                  hint="One key=value pair per line."
                  wide
                >
                  {(props) => (
                    <textarea
                      {...props}
                      className="field__control field__control--mono"
                      rows={4}
                      value={values.paramsText}
                      onChange={setField("paramsText")}
                      data-testid="input-paramsText"
                    />
                  )}
                </Field>
              )}
            </div>
          ) : (
            <div
              className="composition-editor"
              data-testid="composition-editor"
            >
              {(() => {
                const sumCheck = checkAllocationSum(values.members);
                const updateMember = (
                  index: number,
                  updater: (
                    member: CompositionMemberFormValues
                  ) => CompositionMemberFormValues
                ) => {
                  setValues((current) => ({
                    ...current,
                    members: current.members.map((m, i) =>
                      i === index ? updater(m) : m
                    ),
                  }));
                };
                return (
                  <>
                    <div
                      className="composition-editor__status"
                      data-testid="allocation-sum-status"
                      data-valid={String(sumCheck.valid)}
                    >
                      Allocation sum: {sumCheck.sum ?? "invalid"} (must equal 1)
                    </div>
                    {values.members.map((member, index) => {
                      const memberParamFields =
                        STRATEGY_PARAM_FIELDS[member.strategyId] ?? [];
                      return (
                        <div
                          key={index}
                          className="composition-member"
                          data-testid={`composition-member-${index}`}
                        >
                          <div className="form-grid">
                            <Field
                              label="Member ID"
                              path={`composition.members.${index}.id`}
                              error={errorFor(
                                errors,
                                `composition.members.${index}.id`
                              )}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  className="field__control field__control--mono"
                                  value={member.id}
                                  onChange={(event) =>
                                    updateMember(index, (m) => ({
                                      ...m,
                                      id: event.target.value,
                                    }))
                                  }
                                  data-testid={`input-member-${index}-id`}
                                />
                              )}
                            </Field>
                            <Field
                              label="Allocation"
                              path={`composition.members.${index}.allocation`}
                              error={errorFor(
                                errors,
                                `composition.members.${index}.allocation`
                              )}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  className="field__control field__control--mono"
                                  value={member.allocation}
                                  onChange={(event) =>
                                    updateMember(index, (m) => ({
                                      ...m,
                                      allocation: event.target.value,
                                    }))
                                  }
                                  data-testid={`input-member-${index}-allocation`}
                                />
                              )}
                            </Field>
                            <Field
                              label="Strategy"
                              path={`composition.members.${index}.strategy.id`}
                              error={undefined}
                            >
                              {(props) => (
                                <select
                                  {...props}
                                  className="field__control"
                                  value={member.strategyId}
                                  onChange={(event) => {
                                    const nextId = event.target.value;
                                    const asset =
                                      parseAssetList(values.assets)[0] ?? "";
                                    updateMember(index, (m) => ({
                                      ...m,
                                      strategyId: nextId,
                                      strategyVersion:
                                        registeredVersion(nextId) ?? "",
                                      params: defaultParams(
                                        nextId,
                                        values.regime,
                                        asset
                                      ),
                                      paramsText: "",
                                    }));
                                  }}
                                  data-testid={`input-member-${index}-strategyId`}
                                >
                                  {strategyIds.map((id) => (
                                    <option key={id} value={id}>
                                      {id}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </Field>
                            {hasParamFields(member.strategyId) &&
                              memberParamFields.map((param) => (
                                <Field
                                  key={param.key}
                                  label={param.label}
                                  path={`composition.members.${member.id}.${param.key}`}
                                  error={errorFor(
                                    errors,
                                    `composition.members.${member.id}.${param.key}`
                                  )}
                                >
                                  {(props) => (
                                    <input
                                      {...props}
                                      className="field__control field__control--mono"
                                      value={member.params[param.key] ?? ""}
                                      onChange={(event) =>
                                        updateMember(index, (m) => ({
                                          ...m,
                                          params: {
                                            ...m.params,
                                            [param.key]: event.target.value,
                                          },
                                        }))
                                      }
                                      data-testid={`input-member-${index}-param-${param.key}`}
                                    />
                                  )}
                                </Field>
                              ))}
                          </div>
                          {values.members.length > 1 && (
                            <button
                              type="button"
                              className="button button--secondary"
                              onClick={() =>
                                setValues((current) => ({
                                  ...current,
                                  members: current.members.filter(
                                    (_, i) => i !== index
                                  ),
                                }))
                              }
                              data-testid={`remove-member-${index}`}
                            >
                              Remove member
                            </button>
                          )}
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      className="button button--secondary"
                      onClick={() => {
                        const asset = parseAssetList(values.assets)[0] ?? "";
                        setValues((current) => ({
                          ...current,
                          members: [
                            ...current.members,
                            defaultMember(
                              current.members.length,
                              current.regime,
                              asset,
                              "0"
                            ),
                          ],
                        }));
                      }}
                      data-testid="add-member"
                    >
                      Add member
                    </button>
                  </>
                );
              })()}
            </div>
          )}
        </fieldset>

        <div className="scenario-form__actions">
          <button
            type="submit"
            className="button button--primary"
            disabled={running}
            data-testid="run-scenario"
          >
            {running ? "Running…" : "Run simulation"}
          </button>
          {running && (
            <button
              type="button"
              className="button button--secondary"
              onClick={handleCancel}
              data-testid="cancel-scenario"
            >
              Cancel
            </button>
          )}
          <span
            className="scenario-form__status"
            role="status"
            aria-live="polite"
            data-testid="run-status"
          >
            {statusMessage}
          </span>
        </div>

        {error && (
          <div
            className="alert alert--error"
            role="alert"
            data-testid="run-error"
            data-error-kind={error.kind}
          >
            <span className="alert__title">{ERROR_TITLES[error.kind]}</span>
            <p className="alert__body">{error.message}</p>
          </div>
        )}
      </form>

      {run && error === null && (
        <section
          className="panel run-summary"
          aria-label="Run summary"
          data-testid="run-summary"
        >
          <div className="run-summary__header">
            <h3 className="run-summary__title">Run summary</h3>
            <span className="run-summary__meta">
              {scenarioStrategyLabel(run.scenario)} · {run.market.regime} ·{" "}
              {run.result.snapshots.length} snapshots
            </span>
          </div>
          <div className="run-summary__metrics">
            <Metric
              label="Final value"
              value={run.result.finalValue.toString()}
              testId="summary-final-value"
            />
            <Metric
              label="Total interest"
              value={run.result.totalInterest.toString()}
              testId="summary-total-interest"
            />
            <Metric
              label="Total funding"
              value={run.result.totalFunding.toString()}
              testId="summary-total-funding"
            />
            <Metric
              label="Total fees"
              value={run.result.totalFees.toString()}
              testId="summary-total-fees"
            />
          </div>
          <p className="run-summary__note">
            Starting capital {formatDecimal(run.scenario.startingCapital)}.
            Strategy equity at close{" "}
            {formatDecimal(run.result.strategyEquity.toString())}.
          </p>
        </section>
      )}

      {riskMetrics && error === null && (
        <RiskMetricsPanel riskMetrics={riskMetrics} />
      )}

      {run && error === null && (
        <RunChartsPanel
          snapshots={run.result.snapshots}
          initialCash={run.result.initialCash}
        />
      )}
    </div>
  );
}
