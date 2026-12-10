<?php

declare(strict_types=1);

namespace Yuzu\Leads;

use Yuzu\Config\Settings;
use Yuzu\Support\Messages;
use Yuzu\Support\Text;

/** The lead form: its fields (built-in + the pack's), as sent to the widget, and their validation. */
final class LeadForm
{
    public const NAME_MAX = 80;
    public const EMAIL_MAX = 190;
    public const MESSAGE_MAX = 500;

    /** @param array<string, mixed> $pack */
    public function __construct(private readonly Settings $settings, private readonly array $pack)
    {
    }

    public function enabled(): bool
    {
        return $this->settings->bool('leads.enabled', true);
    }

    /** "optional", "required" or "off" for email / message. */
    public function mode(string $field): string
    {
        $v = $this->settings->get('leads.fields.' . $field, 'optional');
        return in_array($v, ['optional', 'required', 'off'], true) ? $v : 'optional';
    }

    /** Fields in display order (GET /config leads.fields). @return list<array<string, mixed>> */
    public function fields(): array
    {
        $label = static fn (string $key) => ['en' => Messages::get($key, 'en'), 'ar' => Messages::get($key, 'ar')];
        $fields = [
            ['id' => 'name', 'type' => 'text', 'required' => true, 'max' => self::NAME_MAX, 'label' => $label('field_name')],
            ['id' => 'phone', 'type' => 'phone', 'required' => true, 'label' => $label('field_phone')],
        ];
        if ($this->mode('email') !== 'off') {
            $fields[] = ['id' => 'email', 'type' => 'email', 'required' => $this->mode('email') === 'required', 'label' => $label('field_email')];
        }
        if ($this->mode('message') !== 'off') {
            $fields[] = ['id' => 'message', 'type' => 'textarea', 'required' => $this->mode('message') === 'required', 'max' => self::MESSAGE_MAX, 'label' => $label('field_message')];
        }
        foreach ((array) ($this->pack['lead_fields'] ?? []) as $f) {
            $fields[] = $f;
        }
        return $fields;
    }

    /**
     * Checks the visitor's input. Unknown keys are ignored.
     *
     * @param array<string, mixed> $input field id => value
     * @return array{0: array{name: string, phone: string, email: ?string, message: ?string, fields: array<string, string>}, 1: array<string, string>}
     *   [clean values, field id => message in $lang]
     */
    public function validate(array $input, string $lang): array
    {
        $errors = [];
        $clean = ['name' => '', 'phone' => '', 'email' => null, 'message' => null, 'fields' => []];
        $str = static fn (mixed $v): string => is_string($v) ? Text::clean($v) : (is_int($v) ? (string) $v : '');
        $line = static fn (string $v): string => trim((string) preg_replace('/\s+/u', ' ', $v));

        $name = $line($str($input['name'] ?? ''));
        if ($name === '') {
            $errors['name'] = Messages::get('lead_required', $lang);
        } elseif (mb_strlen($name) > self::NAME_MAX) {
            $errors['name'] = Messages::get('lead_too_long', $lang, ['max' => self::NAME_MAX]);
        }
        $clean['name'] = $name;

        $phoneRaw = $str($input['phone'] ?? '');
        $phone = $phoneRaw !== '' ? Phone::normalise($phoneRaw) : null;
        if ($phoneRaw === '') {
            $errors['phone'] = Messages::get('lead_required', $lang);
        } elseif ($phone === null) {
            $errors['phone'] = Messages::get('lead_phone', $lang);
        }
        $clean['phone'] = (string) $phone;

        if ($this->mode('email') !== 'off') {
            $email = trim($str($input['email'] ?? ''));
            if ($email === '') {
                if ($this->mode('email') === 'required') {
                    $errors['email'] = Messages::get('lead_required', $lang);
                }
            } elseif (mb_strlen($email) > self::EMAIL_MAX || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
                $errors['email'] = Messages::get('lead_email', $lang);
            } else {
                $clean['email'] = $email;
            }
        }

        if ($this->mode('message') !== 'off') {
            $message = $str($input['message'] ?? '');
            if ($message === '') {
                if ($this->mode('message') === 'required') {
                    $errors['message'] = Messages::get('lead_required', $lang);
                }
            } elseif (mb_strlen($message) > self::MESSAGE_MAX) {
                $errors['message'] = Messages::get('lead_too_long', $lang, ['max' => self::MESSAGE_MAX]);
            } else {
                $clean['message'] = $message;
            }
        }

        foreach ((array) ($this->pack['lead_fields'] ?? []) as $f) {
            $id = (string) $f['id'];
            $value = $line($str($input[$id] ?? ''));
            if ($value === '') {
                if (!empty($f['required'])) {
                    $errors[$id] = Messages::get($f['type'] === 'choice' ? 'lead_choice' : 'lead_required', $lang);
                }
                continue;
            }
            if ($f['type'] === 'choice') {
                if (!in_array($value, array_column((array) $f['options'], 'value'), true)) {
                    $errors[$id] = Messages::get('lead_choice', $lang);
                    continue;
                }
            } elseif (mb_strlen($value) > (int) ($f['max'] ?? 80)) {
                $errors[$id] = Messages::get('lead_too_long', $lang, ['max' => (int) ($f['max'] ?? 80)]);
                continue;
            }
            $clean['fields'][$id] = $value;
        }

        return [$clean, $errors];
    }

    /** The label of a pack field's value ("buy" → "Buy"), for notifications and exports. */
    public function valueLabel(string $id, string $value, string $lang = 'en'): string
    {
        foreach ((array) ($this->pack['lead_fields'] ?? []) as $f) {
            if ($f['id'] === $id && $f['type'] === 'choice') {
                foreach ($f['options'] as $o) {
                    if ($o['value'] === $value) {
                        return (string) ($o['label'][$lang] ?? $o['label']['en'] ?? $value);
                    }
                }
            }
        }
        return $value;
    }

    /** Field id => English label, for the pack's fields. @return array<string, string> */
    public function packLabels(): array
    {
        $out = [];
        foreach ((array) ($this->pack['lead_fields'] ?? []) as $f) {
            $out[(string) $f['id']] = (string) $f['label']['en'];
        }
        return $out;
    }
}
