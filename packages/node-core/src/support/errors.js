// @ts-check
/**
 * Error classes for the PHP exceptions the core throws (spec/v0.3.md 3.6).
 *
 * | PHP                         | Node                   |
 * |-----------------------------|------------------------|
 * | InvalidArgumentException    | InvalidArgumentError   |
 * | OverflowException           | OverflowError          |
 * | (no PHP equivalent: D1 etc.) | UnsupportedError       |
 *
 * Code that PHP wraps in `catch (\Throwable)` catches everything and logs `errorClass(e)` only.
 */

/** A bad argument (PHP InvalidArgumentException). */
export class InvalidArgumentError extends Error {
  /** @param {string} message @param {ErrorOptions} [options] */
  constructor(message, options) {
    super(message, options);
    this.name = 'InvalidArgumentError';
  }
}

/** A value out of range (PHP OverflowException, e.g. Price.micros() above 2^53). */
export class OverflowError extends RangeError {
  /** @param {string} message @param {ErrorOptions} [options] */
  constructor(message, options) {
    super(message, options);
    this.name = 'OverflowError';
  }
}

/** An operation the current store or runtime can't do (e.g. transaction() on D1). */
export class UnsupportedError extends Error {
  /** @param {string} message @param {ErrorOptions} [options] */
  constructor(message, options) {
    super(message, options);
    this.name = 'UnsupportedError';
  }
}

/**
 * The class name to log for a caught value (PHP logs `get_class($e)`), never its message.
 * @param {unknown} e
 * @returns {string}
 */
export function errorClass(e) {
  if (e instanceof Error) {
    return e.name || (e.constructor && e.constructor.name) || 'Error';
  }
  return typeof e;
}
