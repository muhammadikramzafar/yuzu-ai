<?php

declare(strict_types=1);

namespace Yuzu\Crawl;

use DOMDocument;
use DOMElement;
use DOMNode;
use DOMXPath;

/**
 * Turns an HTML page into what the index needs: title, description, language,
 * canonical URL, robots flags, text chunks split by heading, and the page's links.
 * Structured data (JSON-LD) for listings, products and businesses becomes a compact
 * "Details" chunk, because prices, addresses and opening hours are often not in the text.
 */
final class Extractor
{
    public const MIN_CHUNK = 500;
    public const MAX_CHUNK = 900;
    private const TINY = 25;
    private const MAX_DETAILS = 5;

    /** Removed before reading text. */
    private const NOISE_TAGS = ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'form', 'button', 'nav', 'header', 'footer', 'aside', 'select', 'dialog', 'object', 'embed', 'canvas'];

    /**
     * Visitor-written content (comments, reviews): not the site owner's words, so never
     * indexed. Ids are matched exactly, classes as whole class names.
     */
    private const UGC_IDS = ['comments', 'respond', 'reviews'];
    private const UGC_CLASSES = ['comment', 'comments-area', 'comment-list', 'woocommerce-Reviews', 'wp-block-comments'];

    /** Elements read as whole blocks of text. */
    private const BLOCKS = ['p', 'dd', 'dt', 'blockquote', 'pre', 'figcaption', 'address', 'h4', 'h5', 'h6', 'caption', 'summary', 'legend'];

    /** Elements whose text runs on inside the surrounding block. */
    private const INLINE = ['a', 'span', 'strong', 'em', 'b', 'i', 'u', 's', 'small', 'mark', 'code', 'abbr', 'time', 'label', 'sup', 'sub', 'q', 'cite', 'bdi', 'bdo', 'kbd', 'var', 'data', 'font', 'del', 'ins', 'big', 'tt', 'wbr'];

    private const JSONLD_TYPES = ['product', 'offer', 'aggregateoffer', 'realestatelisting', 'residence', 'apartment', 'house', 'singlefamilyresidence', 'apartmentcomplex', 'accommodation', 'place', 'localbusiness', 'organization', 'realestateagent', 'store', 'hotel', 'restaurant'];

    /**
     * @return array{title: string, description: ?string, lang: ?string, canonical: ?string, noindex: bool, nofollow: bool,
     *               chunks: list<array{heading: string, text: string}>, links: list<string>}
     */
    public static function extract(string $html, string $url): array
    {
        $doc = self::load($html);
        $xp = new DOMXPath($doc);

        $base = $url;
        if (($b = self::attr($xp, '//base[@href]', 'href')) !== null && ($r = Url::resolve($url, $b)) !== null) {
            $base = $r;
        }

        $robots = strtolower(implode(',', self::attrs($xp, '//meta[translate(@name,"ROBTSYUZ","robtsyuz")="robots" or translate(@name,"ROBTSYUZ","robtsyuz")="yuzubot"]', 'content')));
        $lang = self::attr($xp, '/html[@lang]', 'lang') ?? self::attr($xp, '//html[@lang]', 'lang');
        $lang = $lang !== null && preg_match('/^[a-z]{2}/i', trim($lang), $m) ? strtolower($m[0]) : null;

        $canonical = null;
        foreach ($xp->query('//link[@href]') ?: [] as $link) {
            /** @var DOMElement $link */
            $rels = preg_split('/\s+/', strtolower(trim($link->getAttribute('rel')))) ?: [];
            if (in_array('canonical', $rels, true)) {
                $canonical = Url::resolve($base, $link->getAttribute('href'));
                break;
            }
        }

        $title = self::clean(self::text($xp, '//title'));
        $title = $title !== '' ? self::stripSiteName($title) : '';
        if ($title === '') {
            $title = self::clean((string) self::metaContent($xp, 'og:title'));
        }
        if ($title === '') {
            $title = self::clean(self::text($xp, '//h1'));
        }
        $description = self::clean((string) (self::metaContent($xp, 'description') ?? self::metaContent($xp, 'og:description') ?? ''));

        // Links come from the whole page (menus included) before noise is removed
        $links = [];
        foreach ($xp->query('//a[@href]') ?: [] as $a) {
            /** @var DOMElement $a */
            $rel = strtolower($a->getAttribute('rel'));
            if (str_contains($rel, 'nofollow')) {
                continue;
            }
            $abs = Url::resolve($base, $a->getAttribute('href'));
            if ($abs !== null) {
                $abs = explode('#', $abs, 2)[0];
                $links[$abs] = true;
            }
        }

        // Structured data before scripts are removed
        $details = [];
        foreach ($xp->query('//script[@type]') ?: [] as $script) {
            /** @var DOMElement $script */
            if (strtolower(trim(explode(';', $script->getAttribute('type'))[0])) === 'application/ld+json') {
                foreach (self::jsonLdDetails($script->textContent) as $d) {
                    $details[$d] = true;
                }
            }
        }

        self::removeNoise($xp);
        $root = self::contentRoot($xp, $doc);

        $chunks = $root !== null ? self::chunk($root) : [];
        foreach (array_slice(array_keys($details), 0, self::MAX_DETAILS) as $d) {
            $chunks[] = ['heading' => 'Details', 'text' => (string) $d];
        }
        if (count($chunks) > 1) {
            $chunks = array_values(array_filter($chunks, static fn (array $c) => mb_strlen($c['heading'] . ' ' . $c['text']) >= self::TINY));
        }

        return [
            'title' => $title,
            'description' => $description !== '' ? $description : null,
            'lang' => $lang,
            'canonical' => $canonical,
            'noindex' => (bool) preg_match('/\b(noindex|none)\b/', $robots),
            'nofollow' => (bool) preg_match('/\b(nofollow|none)\b/', $robots),
            'chunks' => $chunks,
            'links' => array_keys($links),
        ];
    }

    // ---------------------------------------------------------------- loading

    private static function load(string $html): DOMDocument
    {
        $html = self::toUtf8($html);
        // Numeric entities make libxml read every character right, whatever the page declares
        $html = mb_encode_numericentity($html, [0x80, 0x10FFFF, 0, 0x1FFFFF], 'UTF-8');
        // A declared charset would now be wrong (the bytes are ASCII); neutralise it
        $html = (string) preg_replace('/(<meta[^>]+charset\s*=\s*["\']?)[\w\-]+/i', '$1utf-8', $html);

        $doc = new DOMDocument();
        $prev = libxml_use_internal_errors(true);
        $doc->loadHTML($html !== '' ? $html : '<html></html>', LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING | LIBXML_COMPACT);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);
        return $doc;
    }

    private static function toUtf8(string $html): string
    {
        if (str_starts_with($html, "\xEF\xBB\xBF")) {
            $html = substr($html, 3);
        }
        if (mb_check_encoding($html, 'UTF-8')) {
            return $html;
        }
        $charset = null;
        if (preg_match('/<meta[^>]+charset\s*=\s*["\']?([\w\-]+)/i', $html, $m)) {
            $charset = strtolower($m[1]);
        }
        $charset = match ($charset) {
            null, 'iso-8859-1', 'latin1', 'us-ascii' => 'Windows-1252',
            default => $charset,
        };
        try {
            $converted = @mb_convert_encoding($html, 'UTF-8', $charset);
        } catch (\Throwable) {
            $converted = false;
        }
        if (!is_string($converted) || $converted === '') {
            $converted = mb_convert_encoding($html, 'UTF-8', 'Windows-1252');
        }
        return $converted;
    }

    // ---------------------------------------------------------------- head

    private static function text(DOMXPath $xp, string $query): string
    {
        $n = $xp->query($query);
        return $n !== false && $n->length > 0 ? (string) $n->item(0)?->textContent : '';
    }

    private static function attr(DOMXPath $xp, string $query, string $name): ?string
    {
        $n = $xp->query($query);
        if ($n === false || $n->length === 0) {
            return null;
        }
        $el = $n->item(0);
        return $el instanceof DOMElement ? $el->getAttribute($name) : null;
    }

    /** @return list<string> */
    private static function attrs(DOMXPath $xp, string $query, string $name): array
    {
        $out = [];
        foreach ($xp->query($query) ?: [] as $el) {
            if ($el instanceof DOMElement) {
                $out[] = $el->getAttribute($name);
            }
        }
        return $out;
    }

    private static function metaContent(DOMXPath $xp, string $name): ?string
    {
        foreach ($xp->query('//meta[@content]') ?: [] as $m) {
            /** @var DOMElement $m */
            $key = strtolower(trim($m->getAttribute('name') ?: $m->getAttribute('property')));
            if ($key === $name && trim($m->getAttribute('content')) !== '') {
                return $m->getAttribute('content');
            }
        }
        return null;
    }

    /** "Villa 12 | Acme Homes" -> "Villa 12" (only the last part, and only when short). */
    private static function stripSiteName(string $title): string
    {
        if (preg_match('/^(.{3,}?)\s+(?:\||-|–|—|·|»)\s+([^|\-–—·»]{2,60})$/u', $title, $m)) {
            return trim($m[1]);
        }
        return $title;
    }

    // ---------------------------------------------------------------- body

    private static function removeNoise(DOMXPath $xp): void
    {
        $queries = [
            '//' . implode(' | //', self::NOISE_TAGS),
            '//*[@role="navigation" or @role="banner" or @role="contentinfo" or @role="dialog" or @role="alertdialog"]',
            '//*[@aria-hidden="true"] | //*[@hidden]',
            // Cookie / consent banners: matched by id or class, and only when short
            '//*[contains(translate(@id,"COKIENSTGDPR","cokienstgdpr"),"cookie") or contains(translate(@id,"COKIENSTGDPR","cokienstgdpr"),"consent") or contains(translate(@id,"COKIENSTGDPR","cokienstgdpr"),"gdpr")'
                . ' or contains(translate(@class,"COKIENSTGDPR","cokienstgdpr"),"cookie") or contains(translate(@class,"COKIENSTGDPR","cokienstgdpr"),"consent") or contains(translate(@class,"COKIENSTGDPR","cokienstgdpr"),"gdpr")'
                . ' or contains(@id,"onetrust") or contains(@class,"onetrust")]',
            self::ugcQuery(),
        ];
        foreach ($queries as $i => $q) {
            $nodes = $xp->query($q);
            if ($nodes === false) {
                continue;
            }
            $list = iterator_to_array($nodes);
            foreach ($list as $node) {
                if (!$node instanceof DOMElement || $node->parentNode === null) {
                    continue;
                }
                if ($i === 4 && in_array(strtolower($node->nodeName), ['html', 'body'], true)) {
                    continue;
                }
                if ($i === 3 && (in_array(strtolower($node->nodeName), ['html', 'body', 'main', 'article'], true) || mb_strlen($node->textContent) > 1500)) {
                    continue;
                }
                $node->parentNode->removeChild($node);
            }
        }
    }

    private static function ugcQuery(): string
    {
        $tests = ['@itemprop="review"'];
        foreach (self::UGC_IDS as $id) {
            $tests[] = '@id="' . $id . '"';
        }
        foreach (self::UGC_CLASSES as $class) {
            $tests[] = 'contains(concat(" ", normalize-space(@class), " "), " ' . $class . ' ")';
        }
        return '//*[' . implode(' or ', $tests) . ']';
    }

    private static function contentRoot(DOMXPath $xp, DOMDocument $doc): ?DOMNode
    {
        foreach (['//main', '//*[@role="main"]'] as $q) {
            $n = $xp->query($q);
            if ($n !== false && $n->length > 0) {
                return $n->item(0);
            }
        }
        $best = null;
        $bestLen = -1;
        foreach ($xp->query('//article') ?: [] as $a) {
            $len = mb_strlen(trim($a->textContent));
            if ($len > $bestLen) {
                $best = $a;
                $bestLen = $len;
            }
        }
        if ($best !== null && $bestLen > 0) {
            return $best;
        }
        $body = $doc->getElementsByTagName('body')->item(0);
        return $body ?? $doc->documentElement;
    }

    /** @return list<array{heading: string, text: string}> */
    private static function chunk(DOMNode $root): array
    {
        $state = (object) ['sections' => [], 'heading' => '', 'blocks' => [], 'inline' => ''];
        self::walk($root, $state);
        self::flushInline($state);
        self::flushSection($state);

        $chunks = [];
        foreach ($state->sections as [$heading, $blocks]) {
            foreach (self::pack($blocks) as $text) {
                $chunks[] = ['heading' => $heading, 'text' => $text];
            }
        }
        if ($chunks === []) {
            // Only headings on the page: keep them, rather than nothing
            $headings = array_filter(array_map(static fn ($s) => $s[0], $state->sections));
            if ($headings !== []) {
                $chunks[] = ['heading' => '', 'text' => implode("\n", $headings)];
            }
        }
        return $chunks;
    }

    private static function walk(DOMNode $node, object $state): void
    {
        foreach ($node->childNodes as $child) {
            if ($child->nodeType === XML_TEXT_NODE || $child->nodeType === XML_CDATA_SECTION_NODE) {
                $state->inline .= $child->textContent;
                continue;
            }
            if (!$child instanceof DOMElement) {
                continue;
            }
            $tag = strtolower($child->nodeName);
            if ($tag === 'br') {
                $state->inline .= ' ';
            } elseif (in_array($tag, self::INLINE, true)) {
                // Inline elements may still hold block children (e.g. a card link around a heading)
                if (self::hasBlockChild($child)) {
                    self::walk($child, $state);
                } else {
                    $state->inline .= self::spaced($child);
                }
            } elseif ($tag === 'h1' || $tag === 'h2' || $tag === 'h3') {
                self::flushInline($state);
                self::flushSection($state);
                $state->heading = mb_substr(self::clean(self::spaced($child)), 0, 250);
            } elseif (in_array($tag, self::BLOCKS, true)) {
                self::flushInline($state);
                self::addBlock($state, self::spaced($child));
            } elseif ($tag === 'li') {
                self::flushInline($state);
                self::addBlock($state, self::ownText($child), '- ');
                foreach ($child->childNodes as $sub) {
                    if (!$sub instanceof DOMElement) {
                        continue;
                    }
                    $subTag = strtolower($sub->nodeName);
                    if (in_array($subTag, ['ul', 'ol', 'dl', 'table'], true) || (in_array($subTag, ['div', 'p'], true) && self::hasBlockChild($sub))) {
                        self::walk($sub, $state);
                        self::flushInline($state);
                    }
                }
            } elseif ($tag === 'tr') {
                self::flushInline($state);
                $cells = [];
                foreach ($child->childNodes as $cell) {
                    if ($cell instanceof DOMElement && in_array(strtolower($cell->nodeName), ['td', 'th'], true)) {
                        $t = self::clean($cell->textContent);
                        if ($t !== '') {
                            $cells[] = $t;
                        }
                    }
                }
                self::addBlock($state, implode(' | ', $cells));
            } elseif ($tag === 'img') {
                continue;
            } else {
                // Containers (div, section, ul, table, ...): their text is its own block
                self::flushInline($state);
                self::walk($child, $state);
                self::flushInline($state);
            }
        }
    }

    /**
     * Text of an element with a space at <br> and between adjacent child elements, so
     * <span>Process first,</span><span>then software</span> doesn't become "first,then".
     */
    private static function spaced(DOMNode $node): string
    {
        $out = '';
        $prevElement = false;
        foreach ($node->childNodes as $c) {
            if ($c instanceof DOMElement) {
                if (strtolower($c->nodeName) === 'br') {
                    $out .= ' ';
                    $prevElement = false;
                    continue;
                }
                $t = self::spaced($c);
                if ($prevElement && $t !== '') {
                    $out .= ' ';
                }
                $out .= $t;
                $prevElement = true;
            } else {
                $out .= $c->textContent;
                $prevElement = false;
            }
        }
        return $out;
    }

    private static function hasBlockChild(DOMElement $el): bool
    {
        foreach ($el->getElementsByTagName('*') as $d) {
            $t = strtolower($d->nodeName);
            if (in_array($t, ['h1', 'h2', 'h3', 'p', 'li', 'div', 'table', 'section'], true)) {
                return true;
            }
        }
        return false;
    }

    /** Text of a list item without its nested lists. */
    private static function ownText(DOMElement $li): string
    {
        $text = '';
        foreach ($li->childNodes as $c) {
            if ($c instanceof DOMElement && in_array(strtolower($c->nodeName), ['ul', 'ol', 'dl', 'table', 'div', 'p'], true)) {
                if (strtolower($c->nodeName) === 'p' || strtolower($c->nodeName) === 'div') {
                    // p/div inside li are usually the item's own text
                    if (!self::hasBlockChild($c)) {
                        $text .= ' ' . $c->textContent;
                    }
                }
                continue;
            }
            $text .= $c->textContent;
        }
        return $text;
    }

    private static function addBlock(object $state, string $text, string $prefix = ''): void
    {
        $text = self::clean($text);
        if ($text !== '') {
            $state->blocks[] = $prefix . $text;
        }
    }

    private static function flushInline(object $state): void
    {
        if (trim($state->inline) !== '') {
            self::addBlock($state, $state->inline);
        }
        $state->inline = '';
    }

    private static function flushSection(object $state): void
    {
        if ($state->blocks !== [] || $state->heading !== '') {
            $state->sections[] = [$state->heading, $state->blocks];
        }
        $state->blocks = [];
    }

    /**
     * Packs blocks into chunks of about MIN_CHUNK..MAX_CHUNK characters, breaking only
     * between blocks or sentences; a small last piece is merged into the one before.
     *
     * @param list<string> $blocks
     * @return list<string>
     */
    private static function pack(array $blocks): array
    {
        $pieces = [];
        foreach ($blocks as $b) {
            foreach (mb_strlen($b) > self::MAX_CHUNK ? self::splitLong($b) : [$b] as $p) {
                $pieces[] = $p;
            }
        }
        $chunks = [];
        $cur = '';
        foreach ($pieces as $p) {
            if ($cur === '') {
                $cur = $p;
            } elseif (mb_strlen($cur) >= self::MIN_CHUNK || mb_strlen($cur) + 1 + mb_strlen($p) > self::MAX_CHUNK) {
                $chunks[] = $cur;
                $cur = $p;
            } else {
                $cur .= "\n" . $p;
            }
        }
        if ($cur !== '') {
            $last = count($chunks) - 1;
            if ($last >= 0 && mb_strlen($cur) < 200 && mb_strlen($chunks[$last]) + 1 + mb_strlen($cur) <= self::MAX_CHUNK + 200) {
                $chunks[$last] .= "\n" . $cur;
            } else {
                $chunks[] = $cur;
            }
        }
        return $chunks;
    }

    /** @return list<string> pieces of at most MAX_CHUNK characters, cut at sentence ends where possible */
    private static function splitLong(string $text): array
    {
        $sentences = preg_split('/(?<=[.!?؟。])\s+/u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [$text];
        $out = [];
        $cur = '';
        foreach ($sentences as $s) {
            while (mb_strlen($s) > self::MAX_CHUNK) {
                // One huge "sentence": cut at the last space before the limit
                $head = mb_substr($s, 0, self::MAX_CHUNK);
                $cut = mb_strrpos($head, ' ');
                $cut = $cut !== false && $cut > self::MIN_CHUNK / 2 ? $cut : self::MAX_CHUNK;
                if ($cur !== '') {
                    $out[] = $cur;
                    $cur = '';
                }
                $out[] = trim(mb_substr($s, 0, $cut));
                $s = trim(mb_substr($s, $cut));
            }
            if ($cur !== '' && mb_strlen($cur) + 1 + mb_strlen($s) > self::MAX_CHUNK) {
                $out[] = $cur;
                $cur = $s;
            } else {
                $cur = $cur === '' ? $s : $cur . ' ' . $s;
            }
        }
        if ($cur !== '') {
            $out[] = $cur;
        }
        return $out;
    }

    private static function clean(string $s): string
    {
        $s = str_replace("\u{00A0}", ' ', $s);
        return trim((string) preg_replace('/[\s\x{200B}\x{FEFF}]+/u', ' ', $s));
    }

    // ---------------------------------------------------------------- JSON-LD

    /** @return list<string> one compact "Key: value; ..." line per useful item */
    public static function jsonLdDetails(string $json): array
    {
        $json = trim($json);
        $json = (string) preg_replace('/^\s*<!--|-->\s*$/', '', $json);
        $data = json_decode($json, true, 64);
        if (!is_array($data)) {
            // Common breakage: raw newlines/tabs inside strings, trailing commas
            $fixed = (string) preg_replace('/,\s*([}\]])/', '$1', str_replace(["\r", "\n", "\t"], ' ', $json));
            $data = json_decode($fixed, true, 64);
        }
        if (!is_array($data)) {
            return [];
        }
        $nodes = [];
        self::collect($data, $nodes, true, 0);
        $out = [];
        foreach ($nodes as $node) {
            $line = self::describe($node);
            if ($line !== '') {
                $out[$line] = true;
            }
        }
        return array_keys($out);
    }

    /** @param list<array<string, mixed>> $nodes */
    private static function collect(mixed $data, array &$nodes, bool $topLevel, int $depth): void
    {
        if (!is_array($data) || $depth > 6 || count($nodes) >= 20) {
            return;
        }
        if (array_is_list($data)) {
            foreach ($data as $d) {
                self::collect($d, $nodes, $topLevel, $depth + 1);
            }
            return;
        }
        if (isset($data['@graph'])) {
            self::collect($data['@graph'], $nodes, true, $depth + 1);
        }
        $types = self::types($data);
        $wanted = array_intersect($types, self::JSONLD_TYPES) !== [];
        $isOffer = array_intersect($types, ['offer', 'aggregateoffer']) !== [];
        $business = isset($data['openingHours']) || isset($data['openingHoursSpecification']) || (isset($data['address']) && isset($data['telephone']));
        if (($wanted && (!$isOffer || $topLevel)) || ($types !== [] && $business)) {
            $nodes[] = $data;
            // Offers and addresses are described with their parent; things it is "about" are not
            foreach (['about', 'mainEntity', 'itemOffered', 'containsPlace', 'department', 'subOrganization'] as $k) {
                if (isset($data[$k])) {
                    self::collect($data[$k], $nodes, false, $depth + 1);
                }
            }
            return;
        }
        foreach ($data as $k => $v) {
            if (is_array($v) && $k !== '@context') {
                self::collect($v, $nodes, false, $depth + 1);
            }
        }
    }

    /** @return list<string> lower-case schema.org type names */
    private static function types(array $node): array
    {
        $t = $node['@type'] ?? [];
        $out = [];
        foreach ((array) $t as $one) {
            if (is_string($one)) {
                $out[] = strtolower((string) preg_replace('#^.*[/:]#', '', $one));
            }
        }
        return $out;
    }

    private static function describe(array $n): string
    {
        $types = self::types($n);
        $isOrg = array_intersect($types, ['organization', 'place']) !== [];
        $parts = [];
        $add = static function (string $label, ?string $value) use (&$parts): void {
            // phpcs:ignore WordPress.WP.AlternativeFunctions.strip_tags_strip_tags -- framework-free core, also runs outside WordPress where wp_strip_all_tags() does not exist
            $value = $value !== null ? self::clean(html_entity_decode(strip_tags($value), ENT_QUOTES | ENT_HTML5, 'UTF-8')) : '';
            if ($value !== '') {
                $parts[] = $label . ': ' . mb_substr($value, 0, 300);
            }
        };

        $add('Name', self::str($n['name'] ?? $n['headline'] ?? null));
        $typeName = is_array($n['@type'] ?? null) ? ($n['@type'][0] ?? null) : ($n['@type'] ?? null);
        if (is_string($typeName) && !in_array(strtolower($typeName), ['thing', 'webpage'], true)) {
            $add('Type', (string) preg_replace('/(?<=[a-z])(?=[A-Z])/', ' ', (string) preg_replace('#^.*[/:]#', '', $typeName)));
        }
        $add('Price', self::price($n));
        $add('Availability', self::availability($n));
        $add('Brand', self::str($n['brand'] ?? null));
        $add('SKU', self::str($n['sku'] ?? null));
        $add('Bedrooms', self::str($n['numberOfBedrooms'] ?? $n['numberOfRooms'] ?? null));
        $add('Bathrooms', self::str($n['numberOfBathroomsTotal'] ?? $n['numberOfFullBathrooms'] ?? null));
        $add('Size', self::quantity($n['floorSize'] ?? null));
        $add('Address', self::address($n['address'] ?? ($n['itemOffered']['address'] ?? null)));
        $add('Telephone', self::str($n['telephone'] ?? null));
        $add('Email', self::str($n['email'] ?? null));
        $add('Opening hours', self::hours($n));
        if (!$isOrg || count($parts) > 1) {
            $add('Description', isset($n['description']) && is_string($n['description']) ? mb_substr($n['description'], 0, 300) : null);
        }

        // A bare name (e.g. the publisher of an article) is not worth a chunk
        $useful = array_filter($parts, static fn (string $p) => !str_starts_with($p, 'Name: ') && !str_starts_with($p, 'Type: ') && !str_starts_with($p, 'Description: '));
        if ($useful === []) {
            return '';
        }
        return mb_substr(implode('; ', $parts), 0, self::MAX_CHUNK);
    }

    private static function str(mixed $v): ?string
    {
        if (is_string($v) || is_int($v) || is_float($v)) {
            return (string) $v;
        }
        if (is_array($v)) {
            if (array_is_list($v)) {
                $vals = array_filter(array_map([self::class, 'str'], $v), static fn ($s) => $s !== null && $s !== '');
                return $vals !== [] ? implode(', ', array_unique($vals)) : null;
            }
            return self::str($v['name'] ?? $v['value'] ?? $v['@value'] ?? null);
        }
        return null;
    }

    private static function money(mixed $amount, mixed $currency): ?string
    {
        $a = self::str($amount);
        if ($a === null || $a === '') {
            return null;
        }
        $num = str_replace([',', ' '], '', $a);
        if (is_numeric($num)) {
            $decimals = str_contains($num, '.') && (float) $num != floor((float) $num) ? 2 : 0;
            $a = number_format((float) $num, $decimals);
        }
        $c = self::str($currency);
        return trim($a . ' ' . ($c ?? ''));
    }

    private static function price(array $n): ?string
    {
        if (isset($n['price'])) {
            return self::money($n['price'], $n['priceCurrency'] ?? null);
        }
        if (isset($n['lowPrice'])) {
            $low = self::money($n['lowPrice'], $n['priceCurrency'] ?? null);
            $high = isset($n['highPrice']) ? self::money($n['highPrice'], $n['priceCurrency'] ?? null) : null;
            return $high !== null && $high !== $low ? $low . ' to ' . $high : $low;
        }
        if (isset($n['priceSpecification']) && is_array($n['priceSpecification'])) {
            $ps = array_is_list($n['priceSpecification']) ? ($n['priceSpecification'][0] ?? []) : $n['priceSpecification'];
            if (is_array($ps) && isset($ps['price'])) {
                return self::money($ps['price'], $ps['priceCurrency'] ?? null);
            }
        }
        $offers = $n['offers'] ?? null;
        if (is_array($offers)) {
            $list = array_is_list($offers) ? $offers : [$offers];
            $prices = [];
            foreach (array_slice($list, 0, 5) as $o) {
                if (is_array($o) && ($p = self::price($o)) !== null) {
                    $prices[$p] = true;
                }
            }
            return $prices !== [] ? implode(', ', array_keys($prices)) : null;
        }
        return null;
    }

    private static function availability(array $n): ?string
    {
        $a = $n['availability'] ?? null;
        if ($a === null && isset($n['offers']) && is_array($n['offers'])) {
            $o = array_is_list($n['offers']) ? ($n['offers'][0] ?? []) : $n['offers'];
            $a = is_array($o) ? ($o['availability'] ?? null) : null;
        }
        $a = self::str($a);
        return $a !== null ? (string) preg_replace('/(?<=[a-z])(?=[A-Z])/', ' ', (string) preg_replace('#^.*[/:]#', '', $a)) : null;
    }

    private static function quantity(mixed $q): ?string
    {
        if (!is_array($q)) {
            return self::str($q);
        }
        $v = self::str($q['value'] ?? null);
        if ($v === null) {
            return null;
        }
        $unit = self::str($q['unitText'] ?? null) ?? match (strtoupper((string) self::str($q['unitCode'] ?? ''))) {
            'FTK' => 'sq ft',
            'MTK' => 'sq m',
            default => self::str($q['unitCode'] ?? null),
        };
        return trim($v . ' ' . ($unit ?? ''));
    }

    private static function address(mixed $a): ?string
    {
        if (!is_array($a)) {
            return self::str($a);
        }
        if (array_is_list($a)) {
            return self::address($a[0] ?? null);
        }
        $parts = [];
        foreach (['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry'] as $k) {
            $v = self::str($a[$k] ?? null);
            if ($v !== null && $v !== '' && !in_array($v, $parts, true)) {
                $parts[] = $v;
            }
        }
        return $parts !== [] ? implode(', ', $parts) : self::str($a['name'] ?? null);
    }

    private static function hours(array $n): ?string
    {
        $h = self::str($n['openingHours'] ?? null);
        if ($h !== null && $h !== '') {
            return $h;
        }
        $spec = $n['openingHoursSpecification'] ?? null;
        if (!is_array($spec)) {
            return null;
        }
        $out = [];
        foreach (array_is_list($spec) ? $spec : [$spec] as $s) {
            if (!is_array($s)) {
                continue;
            }
            $days = array_map(static fn ($d) => (string) preg_replace('#^.*[/:]#', '', (string) $d), (array) ($s['dayOfWeek'] ?? []));
            $time = trim((self::str($s['opens'] ?? null) ?? '') . '-' . (self::str($s['closes'] ?? null) ?? ''), '-');
            $line = trim(implode(', ', array_filter($days, 'is_string')) . ' ' . $time);
            if ($line !== '') {
                $out[] = $line;
            }
        }
        return $out !== [] ? implode('; ', array_slice($out, 0, 7)) : null;
    }
}
