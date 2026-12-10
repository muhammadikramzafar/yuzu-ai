/**
 * Port of Yuzu\Config\Defaults (packages/php-core/src/Config/Defaults.php): the built-in settings.
 * Same keys, same order, same values. PHP lists are arrays, associative arrays plain objects; an
 * empty PHP array is `[]`.
 */
/** The built-in settings (layer 1 of Settings). */
export class Defaults {
    /**
     * A fresh deep tree on every call: callers may change it freely (PHP arrays are values).
     * @returns {Record<string, unknown>}
     */
    static all(): Record<string, unknown>;
}
