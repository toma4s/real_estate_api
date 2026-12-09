export interface FieldProblem {
  field: string;
  message: string;
}

/**
 * An error the API reports to clients. `code` is a stable, machine-readable
 * identifier (api-spec.md Section 1.1). `message` is safe to show to users.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors: FieldProblem[] = [],
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}
