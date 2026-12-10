# Install Yuzu on any PHP website (plain PHP folder)

This guide is for site owners on shared hosting (cPanel, Plesk, DirectAdmin and similar) who can
upload files but don't use a terminal. It takes about 10 minutes.

> **Arabic summary:** نزّل ملف yuzu-ai-standalone، فك الضغط، وارفع مجلد `yuzu` إلى `public_html`. افتح
> `https://موقعك/yuzu/install.php` واتبع الخطوات، واحفظ رمز الإعداد. بعدها افتح لوحة التحكم، اختر كلمة مرور،
> والصق مفتاح Groq المجاني، ثم أضف سطر الـ script إلى تذييل موقعك.

## What you need

- PHP **8.1 or newer** with the extensions `curl`, `mbstring`, `openssl`, `json`, `dom` and
  `pdo_sqlite` (or `pdo_mysql`). Most hosts have all of them. The installer checks for you.
- FTP access or your hosting panel's **File Manager**.
- A free AI key. The admin panel shows you how to get one (Groq takes two minutes).

## 1. Upload

1. Download `yuzu-ai-standalone-<version>.zip` from the releases page.
2. In your hosting panel open **File Manager** and go to your site's main folder (usually `public_html`).
3. Upload the zip and choose **Extract**. You get a folder called `yuzu`. You can also unzip it on
   your computer and upload the `yuzu` folder with FTP.

The folder should now open at `https://your-site.com/yuzu/`. You can use another name, such as
`/assistant/`: every address in this guide then changes with it.

## 2. Run the installer

Open **`https://your-site.com/yuzu/install.php`** right after uploading.

1. **Show that this is your site.** The installer doesn't open its form until you prove you can
   change files on this server, so a stranger who finds the page can't install Yuzu before you do.
   It shows a file name such as `install-1a2b3c4d5e6f.txt` (different on every server).
   In **File Manager** (or FTP), open the `yuzu` folder, the one that holds `install.php`, create a new
   **empty file** with exactly that name, then press **Check again**. Yuzu deletes the file when the
   install is finished. If it can't, the last page tells you to delete it yourself.
2. **Server check.** Everything should say OK. If something says *Missing*, turn it on in your
   panel ("Select PHP Version" or "MultiPHP Manager" in cPanel), then reload.
3. **Your site.** Enter your business name and your site address. Use the address visitors type,
   with `https://` if your site has it.
4. **Where to keep the data.**
   - **A single file (SQLite)** is recommended because there is nothing to set up.
   - **MySQL:** first create an empty database and a user in cPanel → *MySQL Databases*, add the user
     to the database with *All privileges*, then fill in the form. On cPanel the names start with your
     account name, for example `account_yuzu`. The server is usually `localhost`.
   - **Settings and data folder.** *Outside your public website folder* is the safest choice and
     the default when possible (for example `/home/account/yuzu-data/site-…`). No web address can reach
     it. If your host doesn't allow it, Yuzu uses a protected `yuzu/data/` folder with a random name.
5. Click **Install Yuzu**.

The last page shows:

- your **setup code** (like `K7KP-E53T-FW24`). **Copy it now.** It is shown only once.
- the link to your **admin panel**;
- the **line to add to your site**;
- the **cron** command and address.

After this the installer switches itself off. It never overwrites an existing `config.php`.

## 3. Set up the admin panel

Open the admin link, usually `https://your-site.com/yuzu/admin/`.

1. Enter the setup code and choose a password of at least 10 characters.
2. Open **AI providers**, paste your free key and press **Test**. Paid providers are optional and
   stay off until you choose a paid **AI mode** with a budget ([AI providers](../providers.md)).
3. Open **Assistant** to set the greeting, WhatsApp number, working hours and lead form.
4. Open **Knowledge → Crawl website** so Yuzu reads your pages.

## 4. Add the chat to your site

Paste the line from the installer just before `</body>` on every page. Usually that goes in the
theme's footer file, or in a "footer scripts" / "custom code" box in your site builder:

```html
<script src="/yuzu/widget.js" defer></script>
```

If your server does not support "pretty" addresses (no URL rewriting), the installer detects that and
gives you a longer line instead. Use exactly the line it shows:

```html
<script src="/yuzu/index.php/widget.js" data-api="/yuzu/index.php/" defer></script>
```

You can see the right line any time at `https://your-site.com/yuzu/`.

## 5. Cron (recommended)

Cron removes chats older than your retention setting (30 days by default) and refreshes your site
pages every 7 days once you've crawled them from the panel.

In cPanel open **Cron Jobs**, choose **Once Per Hour** and use one of these:

```
php -q /home/ACCOUNT/public_html/yuzu/cron.php
```

(some hosts need the full path, such as `/usr/local/bin/php` or `/usr/local/bin/ea-php82`)

or, if your host only allows web addresses:

```
wget -q -O /dev/null "https://your-site.com/yuzu/cron.php?token=YOUR_TOKEN"
```

The token is the `cron_token` value in your `config.php` (the installer shows the full address).
Keep it private. A wrong or missing token gets `403`.

## Where things are

| File | What |
|---|---|
| `yuzu/config.php` | Your settings, or a one-line pointer to them outside the web root. **Holds the install secret: never share it.** |
| `…/yuzu-data/site-…/` or `yuzu/data/d-…/` | The SQLite database and a small version marker |
| `yuzu/core/` | The Yuzu engine (never served directly) |

**Backups:** keep `config.php` (and the file it points to) together with the database. Without the
secret in it, saved API keys and lead details cannot be read.

### Optional settings in config.php

```php
'keys'      => ['groq' => ['key' => 'gsk_...']],   // keys here instead of the panel
'mail_from' => 'yuzu@your-site.com',               // sender of lead emails
'ip_header' => 'HTTP_CF_CONNECTING_IP',            // behind Cloudflare: the real visitor IP
'country_header' => 'HTTP_CF_IPCOUNTRY',           // behind Cloudflare: the visitor's country (see below)
'cron'      => ['recrawl_days' => 7],              // 0 = cron never refreshes pages
'dev'       => true,                               // DEVELOPMENT ONLY: never on a live site
```

`dev => true` turns on test mode: sample answers without an AI key, and no Origin checks. Use it only
on your own computer.

`mail_from` is also the sender of the budget emails (80% warning, paid AI paused). Keys for paid
providers go in `keys` the same way, for example `'openai' => ['key' => 'sk-...']` or
`'azure' => ['endpoint' => 'https://my-resource.openai.azure.com', 'key' => '...']`. A key alone
costs nothing. To keep the site on free models for good, add `'allow_paid' => false` to the
`config` array ([details](../configuration.md#allow_paid-changed-in-v02)).

### Visitor country

Yuzu uses the visitor's country only to decide whether Gemini's free tier may answer (not for
visitors in the EEA, the UK or Switzerland). It is never stored or sent to an AI provider. You only
need this if you use Gemini's free tier; without a source, Gemini's free tier is never used.

Set one of these in `config.php`:

```php
'country_header' => 'HTTP_CF_IPCOUNTRY',               // a header you can trust
'country' => fn (array $server) => my_geo_lookup($server['REMOTE_ADDR'] ?? ''),  // your own lookup
```

- `country_header` names the header as PHP sees it in `$_SERVER` (like `ip_header`). Use
  `HTTP_CF_IPCOUNTRY` only when your site is reachable through Cloudflare alone.
- `country` is a function that gets `$_SERVER` and returns a two-letter code or `null`. It wins over
  `country_header`. A function name as a string is not accepted. If it throws, the visitor counts
  as unknown. `my_geo_lookup` above stands for your own code.

When either is set, it is Yuzu's only country source. With neither, you can turn on **Trust
Cloudflare's country header** in the panel under **AI mode → Visitor country** instead. See
[configuration](../configuration.md#visitor-country-geo).

## Updating

Upload the new `yuzu` folder over the old one. Your `config.php` and data are not in the zip, so
they stay. Yuzu upgrades its tables on its own the next time it runs.

## nginx

nginx ignores `.htaccess`. Add the blocks from `yuzu/nginx.conf.example` to your server
configuration, or ask your host to. Without them Yuzu still works at the `/yuzu/index.php/...`
addresses, but you must also block `/yuzu/config.php`, `/yuzu/core/`, `/yuzu/app/` and `/yuzu/data/`.

## Troubleshooting

- **"500 Internal Server Error" on every /yuzu/ address:** your host doesn't allow a line in
  `yuzu/.htaccess`. Delete the `Options -Indexes` block and try again.
- **"Yuzu needs PHP 8.1 or newer":** choose a newer PHP version for your domain in the panel.
- **The chat doesn't appear:** open `https://your-site.com/yuzu/health`. `"ready": false` means
  no working AI key yet (add one in the panel). Also check that the site address in
  *Assistant → Your business* matches the address in the browser (`www.` or not, `https`). For a second
  address, add it under *Other websites allowed*.
- **Lost the setup code before choosing a password:** from a terminal (or a host's "run command"
  feature) run `php yuzu/cron.php --setup-code`. Or delete `yuzu/config.php` and the data folder it
  points to, then run the installer again. That starts over, which is fine before the first setup.
- **Forgot the admin password:** delete the `secret.admin_password` row in the `yuzu_settings` table
  (phpMyAdmin or an SQLite tool). The panel then asks for the setup code again.

## Security notes

- The installer works only after you create the unlock file it names in the `yuzu` folder, so only
  someone with access to your files can install. If the installer says "already installed" and you
  didn't run it, delete `config.php` and the data folder and run it again.
- `.htaccess` blocks web access to `config.php`, `core/`, `app/`, `data/` and docs. The data folder
  also has its own deny file, an empty `index.php` and a random name.
- Use HTTPS. The admin login cookie is then marked Secure.
