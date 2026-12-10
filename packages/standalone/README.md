# Yuzu AI, plain PHP folder

The AI chat assistant for any PHP website (cPanel, Plesk, DirectAdmin; Apache, LiteSpeed or nginx).
You only need FTP or your hosting file manager. You don't need a terminal.

1. Upload this `yuzu` folder into your website's main folder (usually `public_html`), so it
   opens at `https://your-site.com/yuzu/`.
2. Open `https://your-site.com/yuzu/install.php`. To prove the site is yours, it asks you to create
   an empty file named like `install-1a2b3c4d5e6f.txt` in the `yuzu` folder (File Manager or FTP).
   Press **Check again**, fill in the form, and it creates the storage and shows your **setup code**
   once. Yuzu deletes that file when it finishes.
3. Open the admin panel it links to, enter the setup code, choose a password and paste a free AI key.
4. Paste the line the installer shows (`<script src="/yuzu/widget.js" defer></script>`) before
   `</body>` in your site's footer.
5. Optional: add `cron.php` to cPanel **Cron Jobs**, hourly. It removes old chats and keeps the site pages up to date.

Needs PHP 8.1+ with curl, mbstring, openssl, dom and pdo_sqlite (or pdo_mysql).

The full guide, including troubleshooting, nginx, MySQL and updates, is `docs/install/php.md` in the
[Yuzu repository](https://github.com/muhammadikramzafar/yuzu-ai/blob/main/docs/install/php.md).
For help, get in touch through [muhammadikram.dev](https://muhammadikram.dev).

**Arabic:** ارفع مجلد `yuzu` إلى المجلد الرئيسي لموقعك، ثم افتح `/yuzu/install.php` واتبع الخطوات.
