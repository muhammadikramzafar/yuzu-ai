<?php

declare(strict_types=1);

namespace Yuzu\Support;

/** Visitor-facing system messages in English and Arabic. */
final class Messages
{
    private const TEXT = [
        'invalid' => [
            'en' => 'Type a question first.',
            'ar' => 'اكتب سؤالك أولاً.',
        ],
        'too_long' => [
            'en' => 'That message is too long. Please keep it under {max} characters.',
            'ar' => 'الرسالة طويلة جداً. يرجى ألا تتجاوز {max} حرفاً.',
        ],
        'conversation_full' => [
            'en' => 'This chat has reached its length limit. Start a new chat to keep going.',
            'ar' => 'وصلت هذه المحادثة إلى الحد الأقصى. ابدأ محادثة جديدة للمتابعة.',
        ],
        'rate_limited' => [
            'en' => "You've sent a lot of messages in a short time. Please try again later, or contact us directly.",
            'ar' => 'أرسلت رسائل كثيرة خلال وقت قصير. يرجى المحاولة لاحقاً أو التواصل معنا مباشرة.',
        ],
        'unavailable' => [
            'en' => "The assistant is taking a short break (the AI service is busy). Please try again in a minute, or contact us directly.",
            'ar' => 'المساعد في استراحة قصيرة (خدمة الذكاء الاصطناعي مشغولة). يرجى المحاولة بعد دقيقة أو التواصل معنا مباشرة.',
        ],
        'disabled' => [
            'en' => 'The assistant is switched off right now. Please contact us directly.',
            'ar' => 'المساعد متوقف حالياً. يرجى التواصل معنا مباشرة.',
        ],
        'forbidden_origin' => [
            'en' => 'This assistant only works on its own website.',
            'ar' => 'هذا المساعد يعمل على موقعه فقط.',
        ],
        'server_error' => [
            'en' => 'Something went wrong. Please try again.',
            'ar' => 'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
        ],
        'not_found' => ['en' => 'Not found.', 'ar' => 'غير موجود.'],
        'method_not_allowed' => ['en' => 'Method not allowed.', 'ar' => 'الطريقة غير مسموحة.'],
        'contact' => ['en' => 'Contact us', 'ar' => 'تواصل معنا'],
        'whatsapp' => ['en' => 'WhatsApp', 'ar' => 'واتساب'],

        // Leads, hand-off and privacy (spec/week4.md)
        'consent_required' => [
            'en' => 'Please agree to the privacy terms first.',
            'ar' => 'يرجى الموافقة على شروط الخصوصية أولاً.',
        ],
        'lead_invalid' => [
            'en' => 'Please check the highlighted fields.',
            'ar' => 'يرجى مراجعة الحقول المحددة.',
        ],
        'lead_required' => ['en' => 'Please fill this in.', 'ar' => 'يرجى تعبئة هذا الحقل.'],
        'lead_too_long' => ['en' => 'Please keep this under {max} characters.', 'ar' => 'يرجى ألا يتجاوز هذا {max} حرفاً.'],
        'lead_phone' => [
            'en' => 'Enter a valid mobile number, like 050 123 4567 or +971 50 123 4567.',
            'ar' => 'أدخل رقم جوال صحيحاً، مثل 050 123 4567 أو ‎+971 50 123 4567.',
        ],
        'lead_email' => ['en' => 'Enter a valid email address.', 'ar' => 'أدخل بريداً إلكترونياً صحيحاً.'],
        'lead_choice' => ['en' => 'Please choose one of the options.', 'ar' => 'يرجى اختيار أحد الخيارات.'],
        'lead_thanks' => [
            'en' => 'Thanks {name}! The team will contact you soon.',
            'ar' => 'شكراً {name}! سيتواصل معك الفريق قريباً.',
        ],
        'lead_thanks_closed' => [
            'en' => 'Thanks {name}! The team will contact you when we open, {when}.',
            'ar' => 'شكراً {name}! سيتواصل معك الفريق عند بدء الدوام، {when}.',
        ],
        'handoff_greeting' => ['en' => 'Hello {site}!', 'ar' => 'مرحباً {site}!'],
        'handoff_ref' => ['en' => 'Ref: {ref}', 'ar' => 'رقم المرجع (Ref): {ref}'],
        'field_name' => ['en' => 'Name', 'ar' => 'الاسم'],
        'field_phone' => ['en' => 'Mobile number', 'ar' => 'رقم الجوال'],
        'field_email' => ['en' => 'Email', 'ar' => 'البريد الإلكتروني'],
        'field_message' => ['en' => 'Anything else?', 'ar' => 'تفاصيل إضافية'],
    ];

    /** @param array<string, string|int> $vars */
    public static function get(string $key, string $lang = 'en', array $vars = []): string
    {
        $lang = $lang === 'ar' ? 'ar' : 'en';
        $text = self::TEXT[$key][$lang] ?? self::TEXT[$key]['en'] ?? $key;
        foreach ($vars as $k => $v) {
            $text = str_replace('{' . $k . '}', (string) $v, $text);
        }
        return $text;
    }
}
