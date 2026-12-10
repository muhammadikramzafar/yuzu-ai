<?php

declare(strict_types=1);

use Yuzu\Support\Messages;

/** spec/fixtures/messages.json (spec/v0.3.md 21.5): every visitor message, shared with the Node core. */
function messages_fixtures(): array
{
    static $data = null;
    return $data ??= json_decode((string) file_get_contents(dirname(__DIR__, 3) . '/spec/fixtures/messages.json'), true, 512, JSON_THROW_ON_ERROR);
}

T::test('messages.json: keys in order and every text in en and ar', function () {
    $text = (new ReflectionClassConstant(Messages::class, 'TEXT'))->getValue();
    T::same(messages_fixtures()['keys'], array_keys($text));
    foreach (messages_fixtures()['messages'] as $c) {
        T::same($c['text'], Messages::get($c['key'], $c['lang'], $c['vars']), $c['key'] . '/' . $c['lang']);
        if (isset($c['raw'])) {
            T::same($c['raw'], $text[$c['key']][$c['lang']], $c['key'] . '/' . $c['lang'] . ' (raw)');
        }
    }
});
