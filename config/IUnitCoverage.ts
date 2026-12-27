/** The statements of one package and the places of those no unit test ran. */
export interface IUnitCoverage {
  /** All statements of the package. */
  statements: number;
  /** Each place without a run, in the order of the sources. */
  missed: {
    /** Path in the checkout. */
    file: string;
    /** Line the place begins in, from 1. */
    line: number;
    /** Statements that begin there and never ran. */
    statements: number;
  }[];
}
