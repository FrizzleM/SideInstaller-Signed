"""The site (sideinstaller.net), rebuilt from the releases.

  index.html    the overview: what SideInstaller is and how it works
  install.html  the latest stable release, one row per signed certificate
  beta.html     the newest prerelease, or site/beta-closed.html without one
  help.html     tutorials, questions, the community and donations
  loopback.html  Loopback.conf for WireGuard, which replaced LocalDevVPN
  certificate.html  the private-certificate store, while STORE_OPEN
  assets/       the stylesheet, the script, the icons and the images
  stable/       install.html's OTA manifests, each pointing at an IPA on the release
  beta/         beta.html's
  terms.html, open.html, the icons and the DNS profile, from the main repository

Every page is a file in site/ with {{TOKENS}} in it. {{HEAD}}, {{NAV}} and
{{FOOTER}} are the shared pieces in site/partials/; the rest come from the
release's state.

Rows are ordered so the certificates that work come first: valid, then never
confirmed, then revoked or expired; longest-lived first within each group."""
from __future__ import annotations

import hashlib
import html
import re
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path

from . import ipa
from . import state as st
from .github import GitHub, discover_token
from .util import Fatal, iso, log, parse_iso, pmap, utcnow, warn

STATIC_FILES = ("favicon-32.png", "favicon-192.png", "app-icon.png",
                "SideInstallerDNS.mobileconfig", "terms.html", "open.html")
# Pages that say the same thing whatever the release holds.
PLAIN_PAGES = ("index.html", "help.html", "loopback.html")
PARTIALS = ("head", "nav", "footer")
# The store's Terms of Sale and privacy notice, which go into terms.html only
# while the store is on (see the file's own comment), and the mark on what's
# still to fill in.
STORE_TERMS = "terms-store.html"
STORE_TERMS_TODO = 'class="todo"'
# Shared files every page links to. GitHub Pages lets browsers keep any file
# for ten minutes, so a page deployed after them could meet the copies from
# before and draw with the old styles and icons. Each link carries a hash of
# the file's contents, so a changed file is a new address.
VERSIONED = ("site.css", "site.js", "icons.svg", "store.js", "snow.js", "affiliate.js")
VERSIONED_LINK = re.compile(r'assets/(' + "|".join(re.escape(n) for n in VERSIONED) + r')(?=["#])')
HEADLINE = "SideInstaller install guide"
# install.html has no line under its headline; the paused and beta pages do.
TAGLINE = ""
# While siboot's steps can't be followed (Open Minis off the App Store, from
# 2026-11-28 until siboot 1.0.0 moved to rootshell; a-Shell since 2.0.0),
# install.html folds them into a closed section under Legacy ({{SIBOOT_FOLD_OPEN}} … {{SIBOOT_FOLD_CLOSE}})
# and opens Legacy; a banner in partials/nav.html said why.
SIBOOT_PAUSED = False
PAUSED_TAGLINE = ("Open Minis is off the App Store for now, so install from a certificate "
                  "under Legacy on the iPhone you want to set up.")
SIBOOT_FOLD_OPEN = ('<details class="legacy siboot" id="siboot">\n'
                    '      <summary>siboot <small>Open Minis, off the App Store for now</small>'
                    '<svg class="icon" aria-hidden="true"><use href="assets/icons.svg#chevron-down"/></svg></summary>\n'
                    '      <div class="legacy-body">')
SIBOOT_FOLD_CLOSE = '      </div>\n    </details>'
BETA_HEADLINE = "Install the beta"
# siboot installs the latest stable release, so a beta only comes from the
# certificates: beta.html opens Legacy ({{LEGACY_OPEN}}) and says so.
BETA_TAGLINE = ("A beta test build, not the public release. Install it from a certificate "
                "under Legacy: siboot's steps install the public release.")
# The private certificates: certificate.html sells one for a device through
# the store's API (a service of its own, at STORE_API), and promos for it sit
# on Install, Overview, Help and in the footer. False leaves all of it out of
# the site. Once sales have started, leave it True: Stripe's emails link to
# certificate.html. To stop selling for a while, switch the store's own
# SALES_OPEN off instead, and the page says it isn't selling.
STORE_OPEN = True
# With the store open, False keeps it unlisted: certificate.html and the Terms
# of Sale go up, but none of the promos below, and search engines are asked
# to leave the page out. True puts the promos up: public since 10 December
# 2026, after a real purchase went through.
STORE_LISTED = True
STORE_API = "https://api.sideinstaller.net"
# The cheapest certificate's price: the pages say "from" it. The order page
# reads the whole price list from the store's /status.
STORE_PRICE = "€6"
# What an affiliate earns from each certificate bought through their link
# (certificate.html?ref=<code>); the store's AFFILIATE_CENTS says the same.
STORE_CUT = "€1.20"
# The Christmas offer, from 24 December 2026 to "until": a bar over every page's
# navigation, the promos and the order page say what Basic cost before, and
# it snows on the order page (assets/snow.js). Pages carry the words for both
# during and after, and assets/site.js swaps them at "until", so none goes on
# about the offer if the site isn't rebuilt that day. Prices stay as they are
# when it ends. "was" is the lowest price that certificate sold at in the 30
# days before, which is what a crossed-out price has to be. The order page's
# own come from the store's /status: keep its OFFER_UNTIL in step. The Basic
# sold until 24 December always cost €6, without PPQless: next to a crossed-out
# price, say "with PPQless protection". None: no offer.
STORE_OFFER: dict[str, str] | None = {
    "until": "2027-01-07T00:00:00+01:00", "price": "€6", "was": "€9.25", "off": "35%",
}
# What it puts on the pages. {offer_price}, {offer_was} and {offer_off} are STORE_OFFER's.
STORE_OFFER_BAR = (
    '<aside class="offer-bar" aria-label="Christmas offer" data-offer>\n'
    '  <a class="wrap offer-bar-in" href="certificate.html">\n'
    '    <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#snowflake"/></svg>\n'
    '    <span><b>Christmas offer:</b> a PPQless-protected certificate for <b>{offer_price}</b> instead of <s>{offer_was}</s></span>\n'
    '    <svg class="icon offer-bar-go" aria-hidden="true"><use href="assets/icons.svg#chevron-right"/></svg>\n'
    '  </a>\n'
    '</aside>\n')
STORE_OFFER_LINE = ('<span class="offer-line" data-offer>Christmas offer: Basic with PPQless protection for <strong>{offer_price}</strong> '
                    'instead of <s>{offer_was}</s>, for a year.</span>')
STORE_OFFER_CARD = (
    '\n          <div class="offer-card" data-offer>\n'
    '            <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#snowflake"/></svg>\n'
    '            <p><b>Christmas offer</b>Basic with PPQless protection, for a year</p>\n'
    '            <p class="offer-card-price"><strong>{offer_price}</strong><span><span class="visually-hidden">instead of </span>'
    '<s>{offer_was}</s> <span class="offer-tag">−{offer_off}</span></span></p>\n'
    '          </div>')
STORE_OFFER_FAQ = (
    '\n      <details data-offer>\n'
    '        <summary>What\'s the Christmas offer?<svg class="icon" aria-hidden="true">'
    '<use href="assets/icons.svg#chevron-down"/></svg></summary>\n'
    '        <div>\n'
    '          <p>Basic certificates, with PPQless protection, cost less: {offer_price} instead of {offer_was} with 60 days of free replacement, '
    'and less with the longer ones too. There\'s no code to enter: the price you see is the price you pay.</p>\n'
    '          <p>A crossed-out price is the lowest that certificate had in the 30 days before the offer began, on '
    '24 December 2026. It was called PPQless then, and has been sold with these replacements since 22 December. '
    'The Basic sold before, for {offer_price}, was a different certificate, without PPQless protection.</p>\n'
    '        </div>\n'
    '      </details>')
# The promos, in the order they appear: Overview's gold button beside Install,
# inside Legacy above the certificates, beside Install's help panel,
# over Overview's last panel, then Help's answers and the footer's link.
# {price} is STORE_PRICE, {cut} STORE_CUT, {from} "From {price} for a year." or
# the offer, and {tag} the offer's price beside a button's or a link's words.
STORE_PROMOS = {
    "{{STORE_HERO}}": (
        '\n        <a class="btn btn-lg btn-gold" href="certificate.html">\n'
        '          <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#seal"/></svg>Get your cert{tag}\n'
        '        </a>'),
    "{{STORE_PROMO_LEGACY}}": (
        '<div class="promo">\n'
        '          <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#lock"/></svg>\n'
        '          <p><b>Rather have a certificate of your own?</b> One registered to your device alone, '
        'not shared like these. {from}</p>\n'
        '          <a class="btn btn-sm btn-secondary" href="certificate.html">Get yours</a>\n'
        '        </div>'),
    "{{STORE_PANEL}}": (
        '<div class="panel">\n'
        '      <h2 class="title">Your own certificate</h2>\n'
        '      <p>A signing certificate registered to your iPhone or iPad alone, not shared like the ones '
        'under Legacy. {from}</p>\n'
        '      <a class="btn btn-secondary" href="certificate.html">Learn more</a>\n'
        '    </div>'),
    "{{STORE_PROMO_START}}": (
        '<div class="promo promo-wide" data-reveal>\n'
        '      <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#lock"/></svg>\n'
        '      <p><b>Rather not share a certificate?</b> A private one is registered to your device alone. '
        '{from}</p>\n'
        '      <a class="btn btn-secondary" href="certificate.html">Learn more</a>\n'
        '    </div>'),
    "{{STORE_FAQ_PICK}}": (
        '<p>Rather not share one? A <a href="certificate.html">private certificate</a> is registered to '
        'your device alone.</p>'),
    "{{STORE_FAQ}}": (
        '<details>\n'
        '        <summary>What\'s a private certificate?<svg class="icon" aria-hidden="true">'
        '<use href="assets/icons.svg#chevron-down"/></svg></summary>\n'
        '        <div>\n'
        '          <p>A signing certificate registered to one iPhone or iPad, by its UDID. The certificates '
        'under Legacy are shared by everyone who installs from them; a private one is yours alone.</p>\n'
        '          <p>{from} Sign SideInstaller or any other app with it, in a signing '
        'app such as Feather or ESign. Apple can still revoke any certificate: on iPhone, one is replaced '
        'free for as long as the protection you choose lasts, and on iPad there\'s no replacement.</p>\n'
        '          <p><a href="certificate.html">Get a private certificate</a></p>\n'
        '        </div>\n'
        '      </details>\n'
        '      <details>\n'
        '        <summary>Is there an affiliate program?<svg class="icon" aria-hidden="true">'
        '<use href="assets/icons.svg#chevron-down"/></svg></summary>\n'
        '        <div>\n'
        '          <p>Yes. Ask on the <a href="https://discord.gg/sQ5Y8vbYJS" target="_blank" rel="noopener">'
        'Discord</a> for your own link to the <a href="certificate.html">private certificate</a> page. Every '
        'certificate bought through it earns you {cut}, and buyers pay the usual price.</p>\n'
        '        </div>\n'
        '      </details>'),
    "{{STORE_FAQ_COST}}": (
        '<p>The <a href="certificate.html">private certificates</a> are an optional extra, sold '
        'separately. You don\'t need one to install or use SideInstaller.</p>'),
    "{{STORE_FOOTER}}": '<li><a href="certificate.html">Private certificate {tag}</a></li>',
}
# Overview's GitHub button: beside Install, or with the store on (when the gold
# button takes that place), beside Join the Discord.
HERO_GITHUB = ('\n        <a class="btn btn-lg btn-secondary" href="https://github.com/FrizzleM/SideInstaller" '
               'target="_blank" rel="noopener">\n'
               '          <svg class="icon" aria-hidden="true"><use href="assets/icons.svg#github"/></svg>GitHub\n'
               '        </a>')
# The navigation's button, left off the pages it would only point back to.
NAV_CTA = '<a class="btn btn-sm btn-primary" href="install.html">Install</a>'
# Points at https://sideinstaller.net/install.html, so only that page shows it.
HANDOFF_QR = ('<div class="qr"><img src="assets/qr-install.svg" width="112" height="112" '
              'alt="QR code for the install page"></div>')


def _esc(value: str) -> str:
    return html.escape(value, quote=True)


def countdown(days: int | None) -> tuple[str, str]:
    """(class, label) of the days-left text; the page's script redraws it."""
    if days is None:
        return "unknown", "Unknown"
    if days < 0:
        return "bad", "Expired"
    if days == 0:
        return "crit", "Expires today"
    if days == 1:
        return "crit", "1 day left"
    if days <= 7:
        return "crit", f"{days} days left"
    if days <= 30:
        return "warn", f"{days} days left"
    return "good", f"{days} days left"


def card(entry: dict, install_url: str, now: datetime) -> str:
    """One certificate's row. Only a certificate Apple still honours is marked;
    assets/site.js reads the data attributes to sort, search and recount."""
    expiry = st.effective_expiry(entry)
    days = st.days_left(expiry, now)
    status = entry.get("status", "unknown")
    name = _esc(entry.get("display_name") or entry["name"])
    cls, label = countdown(days)
    meta = []
    if status == "valid":
        meta.append('<span class="status"><i class="dot good"></i>Valid</span>')
    if expiry:
        meta.append(f"<span>Expires {expiry.date().isoformat()}</span>")
    if cls != "unknown":
        meta.append(f'<span class="days {cls}">{label}</span>')
    sep = '<span class="sep">·</span>'
    meta_line = f'<p class="cert-meta">{sep.join(meta)}</p>' if meta else ""
    expires_attr = f' data-expires="{iso(expiry)}"' if expiry else ""
    return (f'            <li class="cert" data-name="{name}" data-days="{days if days is not None else -999999}"'
            f'{expires_attr} data-rank="{st.rank(entry)}" data-status="{status}">\n'
            f'              <div class="cert-main">\n'
            f'                <h3 class="cert-name">{name}</h3>\n'
            f'                {meta_line}\n'
            f'              </div>\n'
            f'              <a class="btn btn-sm btn-secondary" href="{_esc(install_url)}">Install</a>\n'
            f'            </li>\n')


def _count(n: int, noun: str) -> str:
    return f"{n} {noun}" if n == 1 else f"{n} {noun}s"


def install_tokens(state: dict, *, manifest_base: str, page_title: str, headline: str, tagline: str,
                   download_url: str, page_url: str, qr: str, prefix: str, now: datetime) -> dict[str, str]:
    """What an install page (install.html, beta.html) shows of its release."""
    entries = st.sort_for_display(st.signed(state), now)
    cards = "".join(card(e, f"itms-services://?action=download-manifest&url={manifest_base}/"
                            f"{prefix}-{e['name']}.plist", now) for e in entries)
    if not cards:
        cards = '            <li class="certs-none">No signed builds are available yet. Check back soon.</li>\n'
    valid = sum(1 for e in entries if e.get("status") == "valid")
    paris = now.astimezone(_paris())
    return {
        "{{PAGE_TITLE}}": _esc(page_title),
        "{{HEADLINE}}": _esc(headline),
        "{{APP_TAGLINE}}": f'<p class="lead rise" style="--i:1">{_esc(tagline)}</p>' if tagline else "",
        "{{LAST_UPDATED}}": paris.strftime("%d %b %Y, %H:%M CET"),
        "{{LATEST_RELEASE_URL}}": _esc(download_url),
        "{{REPO_NOTE}}": (f"Built automatically · signed with {_count(len(entries), 'certificate')}, "
                          f"{valid} currently valid"),
        "{{PAGE_URL}}": _esc(page_url),
        "{{HANDOFF_QR}}": qr,
        "{{CARDS}}": cards.strip(),
    }


def store_tokens(store_open: bool, store_api: str, listed: bool = True,
                 now: datetime | None = None) -> dict[str, str]:
    """The store's promos and certificate.html's settings, or nothing of the
    store while it's off, and no promos while it's unlisted. Install's last row
    is a pair with the store's panel, or its help panel alone. The offer's words
    are left out once it's over."""
    price, cut = _esc(STORE_PRICE), _esc(STORE_CUT)
    promos = store_open and listed
    offer = STORE_OFFER if promos else None
    if offer and (now or utcnow()) >= datetime.fromisoformat(offer["until"]):
        offer = None

    def offered(words: str) -> str:
        if not offer:
            return ""
        for key in ("price", "was", "off"):
            words = words.replace("{offer_%s}" % key, _esc(offer[key]))
        return words

    plain = f"From {price} for a year."
    after = f'<span data-offer-over hidden>{plain}</span>' if offer else plain
    tokens = {"{{STORE_API}}": _esc(store_api.rstrip("/")), "{{STORE_PRICE}}": price, "{{STORE_CUT}}": cut,
              "{{STORE_ROBOTS}}": "" if promos else '<meta name="robots" content="noindex">\n',
              "{{STORE_PAIR}}": "" if promos else " single",
              "{{HERO_GITHUB_BESIDE_INSTALL}}": "" if promos else HERO_GITHUB,
              "{{HERO_GITHUB_BESIDE_DISCORD}}": HERO_GITHUB if promos else "",
              "{{STORE_OFFER_META}}": f'<meta name="store-offer" content="{_esc(offer["until"])}">\n' if offer else "",
              "{{STORE_SNOW}}": '\n<script src="assets/snow.js" defer></script>' if offer else "",
              "{{STORE_OFFER_BAR}}": offered(STORE_OFFER_BAR), "{{STORE_OFFER_CARD}}": offered(STORE_OFFER_CARD),
              "{{STORE_OFFER_FAQ}}": offered(STORE_OFFER_FAQ), "{{STORE_FROM}}": after}
    line = offered(STORE_OFFER_LINE) + after
    tag = offered('<span class="offer-tag" data-offer>{offer_price} <s>{offer_was}</s></span>')
    for token, html_ in STORE_PROMOS.items():
        tokens[token] = (html_.replace("{from}", line).replace("{tag}" if tag else " {tag}", tag).replace("{tag}", tag)
                         .replace("{price}", price).replace("{cut}", cut)) if promos else ""
    return tokens


def store_terms(page: str, partial: str) -> str:
    """terms.html with the store's Terms of Sale and privacy notice added: the
    partial's @contents, @intro, @privacy and @sections parts, each where its
    comment says. Fails rather than leave a part out, since Stripe's checkout
    links to terms.html#sale."""
    parts = dict(re.findall(r"<!-- @(\w+) -->\n(.*?)(?=\n<!-- @|\Z)", partial, re.S))
    missing = sorted({"contents", "intro", "privacy", "sections"} - parts.keys())
    if missing:
        raise Fatal(f"site/partials/{STORE_TERMS} has no {', '.join(missing)} part")
    # The new sections carry on from the page's own numbering.
    num = iter(range(page.count('<span class="num">') + 1, 1000))
    sections = re.sub(r"\{\{num\}\}", lambda _: str(next(num)), parts["sections"])
    for pattern, text, where in (
        (r'(<nav class="toc".*?)(\n[ \t]*</ol>)', parts["contents"], "its contents"),
        (r'(<p class="intro">.*?</p>)()', parts["intro"], "its intro"),
        (r'(<section id="privacy">.*?)(\n[ \t]*</section>)', parts["privacy"], "its Privacy section"),
        (r'()(\n[ \t]*<footer class="footer">)', sections, "its footer"),
    ):
        page, found = re.subn(pattern, lambda m: m.group(1) + "\n" + text.rstrip("\n") + m.group(2),
                              page, count=1, flags=re.S)
        if not found:
            raise Fatal(f"terms.html has changed: the store's terms can't find {where} to go into")
    return page


def asset_versions(assets: Path) -> dict[str, str]:
    return {name: hashlib.sha256((assets / name).read_bytes()).hexdigest()[:10] for name in VERSIONED}


def compose(template: str, parts: dict[str, str], tokens: dict[str, str], *,
            current: str = "", cta: bool = True, versions: dict[str, str] | None = None) -> str:
    """A page from its template: the shared head, navigation and footer first,
    then the tokens. `current` is the navigation link to mark as this page;
    `versions` stamps the links to the shared files (asset_versions)."""
    nav = parts["nav"].replace("{{NAV_CTA}}", NAV_CTA if cta else "")
    if current:
        nav = nav.replace(f'<a href="{current}"', f'<a href="{current}" aria-current="page"')
    page = template
    for token, value in (("{{HEAD}}", parts["head"]), ("{{NAV}}", nav), ("{{FOOTER}}", parts["footer"])):
        page = page.replace(token, value.rstrip("\n"))
    for token, value in tokens.items():
        page = page.replace(token, value)
    if versions:
        page = VERSIONED_LINK.sub(lambda m: f"{m.group(0)}?v={versions[m.group(1)]}", page)
    left = page.find("{{")
    if left != -1:
        raise Fatal(f"a page still has an unfilled token: {page[left:left + 40]!r}")
    return page


def _paris():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo("Europe/Paris")
    except Exception:                          # no tz database: CET without DST
        from datetime import timedelta
        return timezone(timedelta(hours=1))


# ----- reading a release ------------------------------------------------------

def load_release(gh: GitHub, repo: str, release: dict, workdir: Path,
                 prefix: str) -> tuple[dict, dict[str, bytes]]:
    """(state, manifests by file name). A release the old scripts made has no
    state.json; one is pieced together from its TSV files and manifests."""
    tag = release["tag_name"]
    folder = workdir / tag
    assets = {a["name"]: a for a in release.get("assets", [])}
    for _ in range(3):
        if st.STATE_ASSET in assets or "certificate-validity.tsv" in assets:
            break
        # Mid-way through a sign run swapping state.json? Look again shortly.
        time.sleep(3)
        assets = {a["name"]: a for a in gh.release(repo, release["id"]).get("assets", [])}
    else:
        raise Fatal(f"{repo} {tag} has no {st.STATE_ASSET}; not deploying a page without certificates")
    if st.STATE_ASSET in assets:
        state = st.loads(gh.download_asset(repo, assets[st.STATE_ASSET], folder / st.STATE_ASSET).read_bytes())
        if state is None:
            raise Fatal(f"{repo} {tag}: {st.STATE_ASSET} is unreadable")
        return state, {}

    warn(f"{tag} has no {st.STATE_ASSET} yet (made by the old scripts); reading its TSV files")
    def text(name: str) -> str:
        return gh.download_asset(repo, assets[name], folder / name).read_text() if name in assets else ""
    app = dict(line.split("\t", 1) for line in text("app-info.tsv").splitlines() if "\t" in line)
    plists = sorted(n for n in assets if n.endswith(".plist"))
    blobs = pmap(lambda n: gh.download_asset(repo, assets[n], folder / n).read_bytes(), plists, 8)
    manifests = dict(zip(plists, blobs))
    entries, now = {}, utcnow()
    for line in text("certificate-validity.tsv").splitlines()[1:]:
        parts = line.split("\t")
        if len(parts) < 4:
            continue
        name, expires, _, revocation = parts[:4]
        expiry = f"{expires}T00:00:00Z" if len(expires) == 10 else None
        entry = {"name": name, "display_name": name, "certificate_expires": expiry,
                 "ocsp": revocation if revocation in ("valid", "revoked") else "unknown",
                 "ipa": {"name": f"{prefix}-{name}.ipa"}}
        entry["status"] = st.derive_status(entry["ocsp"], parse_iso(expiry), now)
        entries[name] = entry
    return ({"tag": tag, "channel": "beta" if release.get("prerelease") else "stable",
             "app": {"title": app.get("title", ""), "version": app.get("version", "")},
             "certificates": list(entries.values())}, manifests)


# ----- the command ------------------------------------------------------------

def build(*, root: Path, out: Path, static_dir: Path, site_url: str, signed_repo: str,
          main_repo: str, prefix: str, ipa_asset: str, workdir: Path,
          from_dir: Path | None = None, store_open: bool | None = None,
          store_listed: bool | None = None, store_api: str | None = None) -> None:
    """`store_open`, `store_listed` and `store_api` stand in for STORE_OPEN,
    STORE_LISTED and STORE_API, to preview the store against a local copy of
    its API."""
    preview = store_open is not None
    store_open = STORE_OPEN if store_open is None else store_open
    store_listed = STORE_LISTED if store_listed is None else store_listed
    store_api = store_api or STORE_API
    site_url = "https://" + site_url.split("://", 1)[-1].rstrip("/")   # itms-services needs https
    host = site_url.split("://", 1)[-1]
    site = root / "site"
    parts = {name: (site / "partials" / f"{name}.html").read_text(encoding="utf-8") for name in PARTIALS}
    install_page = (site / "install.html").read_text(encoding="utf-8")
    versions = asset_versions(site / "assets")
    now = utcnow()
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)

    pages: list[tuple[str, dict, dict[str, bytes]]] = []
    if from_dir:
        # A dry run's output, for previewing the site locally.
        for path in sorted(from_dir.glob(f"*/{st.STATE_ASSET}")):
            state = st.loads(path.read_bytes())
            if state:
                pages = [p for p in pages if p[0] != state["channel"]] + [(state["channel"], state, {})]
    else:
        gh = GitHub(discover_token())
        latest = gh.latest_release(signed_repo)
        if latest is None:
            raise Fatal(f"{signed_repo} has no release marked Latest, so there is nothing to put on install.html")
        pages.append(("stable",) + load_release(gh, signed_repo, latest, workdir, prefix))
        betas = [r for r in gh.releases(signed_repo) if r.get("prerelease") and not r.get("draft")]
        if betas:
            beta = max(betas, key=lambda r: r.get("created_at") or "")
            pages.append(("beta",) + load_release(gh, signed_repo, beta, workdir, prefix))

    # The version every page's footer shows is the stable release's.
    stable = next((state for channel, state, _ in pages if channel == "stable"), None)
    shared = {"{{APP_VERSION}}": _esc(((stable or {}).get("app") or {}).get("version") or "—"),
              **store_tokens(store_open, store_api, store_listed, now)}

    for channel, state, legacy_manifests in pages:
        folder = out / channel
        folder.mkdir()
        app = state.get("app") or {}
        for entry in st.signed(state):
            plist = f"{prefix}-{entry['name']}.plist"
            if plist in legacy_manifests:
                (folder / plist).write_bytes(legacy_manifests[plist])
                continue
            url = f"https://github.com/{signed_repo}/releases/download/{state['tag']}/{prefix}-{entry['name']}.ipa"
            (folder / plist).write_text(ipa.manifest(url, entry.get("bundle_id", ""),
                                                     app.get("version", ""), app.get("title") or "SideInstaller"))
        if channel == "stable":
            page, title, headline, tagline, qr = "install.html", HEADLINE, HEADLINE, TAGLINE, HANDOFF_QR
            if SIBOOT_PAUSED:
                tagline = PAUSED_TAGLINE
            download = f"https://github.com/{main_repo}/releases/latest/download/{ipa_asset}"
        else:
            page, title, headline, tagline, qr = "beta.html", "SideInstaller beta", BETA_HEADLINE, BETA_TAGLINE, ""
            download = (state.get("unsigned_ipa") or {}).get("url") or \
                f"https://github.com/{main_repo}/releases/tag/{state['tag']}"
        tokens = install_tokens(state, manifest_base=f"{site_url}/{channel}", page_title=title,
                                headline=headline, tagline=tagline, download_url=download,
                                page_url=f"{host}/{page}", qr=qr, prefix=prefix, now=now)
        # The footer names the stable version; the page's own line names this release's.
        tokens = {**shared, "{{PAGE_VERSION}}": _esc(app.get("version") or "—"),
                  "{{LEGACY_OPEN}}": " open" if channel == "beta" or SIBOOT_PAUSED else "",
                  "{{SIBOOT_FOLD_OPEN}}": SIBOOT_FOLD_OPEN if SIBOOT_PAUSED else "",
                  "{{SIBOOT_FOLD_CLOSE}}": SIBOOT_FOLD_CLOSE if SIBOOT_PAUSED else "", **tokens}
        # An install page's own navigation link stands in for the Install button.
        (out / page).write_text(compose(install_page, parts, tokens, current="install.html" if channel == "stable" else "",
                                        cta=False, versions=versions), encoding="utf-8")
        log(f"   {page}: {state['tag']}, {len(st.signed(state))} row(s)")

    # affiliate.html: an affiliate's own page, opened from the link the store's
    # `npm run affiliates -- page <code>` makes. Never indexed, linked from nowhere.
    for page in PLAIN_PAGES + (("certificate.html", "affiliate.html") if store_open else ()):
        template = (site / page).read_text(encoding="utf-8")
        # The order page has the offer in its own words, and nowhere else to send anyone.
        tokens = {**shared, "{{STORE_OFFER_BAR}}": ""} if page == "certificate.html" else shared
        (out / page).write_text(compose(template, parts, tokens, current=page, versions=versions), encoding="utf-8")
    if store_open:
        log(f"   certificate.html: the store, at {store_api}"
            + ("" if store_listed else ", unlisted (no promos, noindex)"))
    if not any(channel == "beta" for channel, _, _ in pages):
        closed = site / "beta-closed.html"
        if closed.exists():
            (out / "beta.html").write_text(compose(closed.read_text(encoding="utf-8"), parts, shared,
                                                   versions=versions), encoding="utf-8")
            log("   beta.html: no prerelease, so the closed-beta page")
    shutil.copytree(site / "assets", out / "assets",
                    ignore=None if store_open else shutil.ignore_patterns("store.js", "snow.js"))
    for name in STATIC_FILES:
        if not (static_dir / name).exists():
            warn(f"{name} is missing from {static_dir}; the site goes out without it")
        elif name == "terms.html" and store_open:
            partial = (site / "partials" / STORE_TERMS).read_text(encoding="utf-8")
            if STORE_TERMS_TODO in partial:
                if not preview:
                    raise Fatal(f"STORE_OPEN is on, but the store's Terms of Sale still have parts to fill in "
                                f"(marked {STORE_TERMS_TODO} in site/partials/{STORE_TERMS})")
                warn("terms.html: the store's Terms of Sale are a draft, with parts still to fill in")
            terms = store_terms((static_dir / name).read_text(encoding="utf-8"), partial)
            (out / name).write_text(terms, encoding="utf-8")
            log("   terms.html: with the store's Terms of Sale and privacy notice")
        else:
            shutil.copyfile(static_dir / name, out / name)
    log(f"   site assembled in {out}")
