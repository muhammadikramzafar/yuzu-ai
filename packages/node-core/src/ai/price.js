// @ts-check
/** Port of Ai\Price. */

import { InvalidArgumentError, OverflowError } from '../support/errors.js';
import { phpRound } from '../support/php.js';

/** @typedef {'catalog'|'provider'|'owner'} PriceSource */

/** A model's price in USD per 1 million tokens, input and output. */
export class Price {
  static SOURCES = Object.freeze(/** @type {PriceSource[]} */ (['catalog', 'provider', 'owner']));

  /** Sanity cap (USD per 1M tokens), far above any real price; keeps micros() in integer range. */
  static MAX = 1_000_000.0;

  /**
   * @param {number} input USD per 1M input tokens
   * @param {number} output USD per 1M output tokens
   * @param {PriceSource} source
   * @param {string|null} [checked] when the price was last checked (catalog), e.g. "2026-12-01"
   */
  constructor(input, output, source, checked = null) {
    for (const [name, value] of /** @type {[string, number][]} */ ([['input', input], ['output', output]])) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Price.MAX) {
        // PHP prints the float constant 1000000.0 as "1000000"
        throw new InvalidArgumentError('Yuzu: price ' + name + ' must be a number from 0 to 1000000');
      }
    }
    if (!Price.SOURCES.includes(source)) {
      throw new InvalidArgumentError('Yuzu: price source must be catalog, provider or owner');
    }
    /** @readonly */ this.input = input;
    /** @readonly */ this.output = output;
    /** @readonly */ this.source = source;
    /** @readonly */ this.checked = checked;
    Object.freeze(this);
  }

  /**
   * Micro-dollars for `inTokens` input and `outTokens` output tokens: ceil(in × input + out × output)
   * (USD per 1M tokens × tokens = micro-dollars). Prices are taken to 6 decimals and summed as
   * integers (BigInt), so float noise never adds a micro. Throws OverflowError above
   * Number.MAX_SAFE_INTEGER (PHP: OverflowException on int overflow).
   * @param {number} inTokens
   * @param {number} outTokens
   * @returns {number}
   */
  micros(inTokens, outTokens) {
    if (!Number.isInteger(inTokens) || !Number.isInteger(outTokens) || inTokens < 0 || outTokens < 0) {
      throw new InvalidArgumentError('Yuzu: token counts must be >= 0');
    }
    const total = BigInt(inTokens) * BigInt(phpRound(this.input * 1_000_000))
      + BigInt(outTokens) * BigInt(phpRound(this.output * 1_000_000));
    if (total > 9223372036854775807n) {
      throw new OverflowError('Yuzu: cost out of range');
    }
    const micros = total / 1_000_000n + (total % 1_000_000n > 0n ? 1n : 0n);
    if (micros > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new OverflowError('Yuzu: cost out of range');
    }
    return Number(micros);
  }
}
