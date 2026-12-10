/**
 * PHP filter_var($value, FILTER_VALIDATE_EMAIL): the address (as a string) when valid, else null
 * (PHP false). Scalars are converted as PHP converts them (phpString); arrays, objects, null and
 * undefined give null.
 * @param {unknown} value
 * @returns {string|null}
 */
export function phpValidateEmail(value: unknown): string | null;
