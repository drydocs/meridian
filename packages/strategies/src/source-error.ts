/**
 * Thrown when a declared price or rate source does not contain data covering
 * the scenario's window for a required asset.
 */
export class MissingSourceDataError extends Error {
  readonly asset: string;
  readonly window: { readonly start: string; readonly end: string };
  readonly source: string;

  constructor(params: {
    asset: string;
    window: { start: string; end: string };
    source: string;
    message?: string;
  }) {
    const msg =
      params.message ??
      `No data available for asset "${params.asset}" across window ${params.window.start} to ${params.window.end} from source "${params.source}"`;
    super(msg);
    this.name = "MissingSourceDataError";
    this.asset = params.asset;
    this.window = params.window;
    this.source = params.source;
    Object.setPrototypeOf(this, MissingSourceDataError.prototype);
  }
}
