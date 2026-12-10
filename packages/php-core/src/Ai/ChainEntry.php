<?php

declare(strict_types=1);

namespace Yuzu\Ai;

use Yuzu\Providers\Provider;

/** One model in the chain, as the Router tries it: the provider plus its billing class, price and region limits. */
final class ChainEntry
{
    public readonly Provider $provider;
    /** @var 'free'|'paid' */
    public readonly string $billing;
    public readonly ?Price $price;
    /** @var list<string> ISO 3166-1 alpha-2 codes where this entry's free tier may not be used; empty = everywhere */
    public readonly array $restrictedRegions;
    public readonly string $label;

    /**
     * A bare `new ChainEntry($provider)` is a free, unrestricted entry.
     *
     * @param 'free'|'paid' $billing
     * @param list<string> $restrictedRegions
     * @param string $label shown in the panel; empty = the slot
     */
    public function __construct(
        Provider $provider,
        string $billing = 'free',
        ?Price $price = null,
        array $restrictedRegions = [],
        string $label = '',
    ) {
        if ($billing !== 'free' && $billing !== 'paid') {
            throw new \InvalidArgumentException('Yuzu: billing must be free or paid');
        }
        // A paid entry is never built without a price: the budget hold is computed from it.
        if ($billing === 'paid' && $price === null) {
            throw new \InvalidArgumentException('Yuzu: a paid chain entry needs a price');
        }
        $regions = [];
        foreach ($restrictedRegions as $code) {
            $code = is_string($code) ? strtoupper(trim($code)) : '';
            if (preg_match('/^[A-Z]{2}$/', $code) !== 1) {
                throw new \InvalidArgumentException('Yuzu: restricted regions must be two-letter country codes');
            }
            $regions[$code] = true;
        }
        $this->provider = $provider;
        $this->billing = $billing;
        $this->price = $price;
        $this->restrictedRegions = array_keys($regions);
        $label = trim($label);
        $this->label = $label !== '' ? $label : $provider->slot();
    }

    public function slot(): string
    {
        return $this->provider->slot();
    }
}
