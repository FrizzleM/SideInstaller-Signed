/* sideinstaller.net: the private-certificate store (certificate.html).

   The purchase is drawn like the app's own setup: one screen at a time, under
   a bar that fills a segment per step. Welcome, the device, the certificate,
   its protection (on iPhone), check and pay, then the order (issuing, the
   download) and setting it up.

   It talks to the store's API, whose address is in the page's store-api meta
   tag: GET /status (whether it sells, and its price list; v=2 says this page
   knows one-time replacement within so many days) and POST /checkout
   to buy, GET /order/:id to follow an order, and plain links to the UDID
   profile and to the certificate's zip.
   What the page opens on depends on what follows the # in its address:

     #udid=…&model=…   back from the UDID profile: the device screen
     #udid=failed      the profile's answer couldn't be read
     #cancelled        back from Stripe's checkout without paying
     #order=…          an order, after paying or from Stripe's email
                       (&download=failed when its download didn't work)

   An affiliate's link is this page with ?ref=<code>. The code stays in the
   address, goes with the UDID profile (whose answer brings it back) and with
   the checkout, and the store credits the affiliate if it's one of theirs.
   It isn't stored anywhere on the device.

   An order's id is all it takes to download its certificate, so it only ever
   travels after the #, which browsers don't send to servers. The UDID is
   kept for this tab only, and taken out of the address once read. Moving
   between screens adds history entries with the same address, so the
   browser's Back button steps back through them too. */
(function () {
  "use strict";

  var doc = document;
  function $(sel) { return doc.querySelector(sel); }
  function $$(sel, root) { return [].slice.call((root || doc).querySelectorAll(sel)); }

  var page = $("#store"), meta = $('meta[name="store-api"]');
  if (!page || !meta || !window.fetch) return;
  var API = (meta.getAttribute("content") || "").replace(/\/+$/, "");

  var ORDER_ID = /^[a-z2-7]{26}$/;
  // The store checks UDIDs and models the same way (src/udid.ts there).
  var UDID_NEW = /^[0-9A-F]{8}-[0-9A-F]{16}$/, UDID_OLD = /^[0-9a-f]{40}$/;
  var MODEL = /^(iPhone|iPad|iPod|Watch|AppleTV|RealityDevice)\d{1,3},\d{1,3}$/;
  var DEVICE_KEY = "si-store-device", TIER_KEY = "si-store-tier";
  // The same rule as the store's (src/affiliates.ts there).
  var REF = /^[a-z0-9][a-z0-9-]{1,31}$/;
  // An order is followed every 3 seconds for 10 minutes, then on request.
  var POLL_MS = 3000, POLL_FOR_MS = 10 * 60 * 1000;
  // A certificate issued this recently gets its moment even on a fresh load:
  // the buyer has most likely just come back from paying.
  var FRESH_MS = 15 * 60 * 1000;

  var calm = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

  function normaliseUdid(value) {
    var s = String(value || "").replace(/\s+/g, "");
    if (UDID_NEW.test(s.toUpperCase())) return s.toUpperCase();
    if (UDID_OLD.test(s.toLowerCase())) return s.toLowerCase();
    return null;
  }
  function kindOfModel(model) {
    if (!MODEL.test(model || "")) return null;
    return model.indexOf("iPhone") === 0 ? "iphone" : model.indexOf("iPad") === 0 ? "ipad" : "other";
  }
  function kindName(kind) { return kind === "ipad" ? "iPad" : "iPhone"; }
  function euros(cents) { return "€" + (cents / 100).toFixed(2); }
  // During the Christmas offer the price list also says what one cost before
  // it (`was`): how much less it is now, and the two prices side by side.
  function offOf(c) { return c.was > c.price ? "−" + Math.floor(100 - 100 * c.price / c.was) + "%" : ""; }
  function wasNode(c) {
    var span = doc.createElement("span"), said = doc.createElement("span"), s = doc.createElement("s");
    span.className = "was";
    said.className = "visually-hidden";
    said.textContent = "was ";
    s.textContent = euros(c.was);
    span.appendChild(said);
    span.appendChild(s);
    return span;
  }
  function tagNode(text) {
    var tag = doc.createElement("span");
    tag.className = "offer-tag";
    tag.textContent = text;
    return tag;
  }
  function priceIn(el, c) {
    el.textContent = c ? euros(c.price) : "…";
    if (c && offOf(c)) el.insertBefore(wasNode(c), el.firstChild);
  }
  // What happens if Apple revokes it, as the store's price list says: { days },
  // { days, once: true } (only the first time), "once" (at any time in its year) or null.
  function replaceSays(r, kind) {
    if (kind === "ipad" || !r) return null;
    if (r === "once") return "Replaced free once";
    if (r.once) return "Replaced free once, within " + r.days + " days";
    return r.days > 365 ? "Replaced free all year" : "Replaced free within " + r.days + " days";
  }

  function readHash() {
    var out = {};
    location.hash.slice(1).split("&").forEach(function (part) {
      if (!part) return;
      var i = part.indexOf("=");
      try {
        out[decodeURIComponent(i < 0 ? part : part.slice(0, i))] = i < 0 ? "" : decodeURIComponent(part.slice(i + 1));
      } catch (e) {}
    });
    return out;
  }
  function affiliate() {
    var m = /[?&]ref=([^&#]*)/.exec(location.search), code = "";
    try { code = m ? decodeURIComponent(m[1]).replace(/^\s+|\s+$/g, "").toLowerCase() : ""; } catch (e) {}
    return REF.test(code) ? code : null;
  }
  var ref = affiliate();
  /* The store owner's test link, certificate.html?test=<key>: the store sells
     to it as if WSF had stock. Kept on this device, so it outlasts the UDID
     profile and Stripe; ?test=off forgets it. */
  var TEST_KEY = "si-store-test";
  var test = (function () {
    var m = /[?&]test=([^&#]*)/.exec(location.search), v = null;
    try {
      if (m) {
        v = decodeURIComponent(m[1]);
        if (/^[A-Za-z0-9_-]{16,128}$/.test(v)) localStorage.setItem(TEST_KEY, v);
        else localStorage.removeItem(TEST_KEY);
      }
      v = localStorage.getItem(TEST_KEY);
    } catch (e) {}
    return v && /^[A-Za-z0-9_-]{16,128}$/.test(v) ? v : null;
  })();
  function here(hash) { return location.pathname + location.search + (hash === undefined ? location.hash : hash); }
  function setHash(hash) {
    try { history.replaceState(history.state, "", here(hash)); } catch (e) {}
  }

  /* Resolves to { ok, status, data } for any answer, and rejects only when
     the store can't be reached at all. */
  function api(method, path, body) {
    var init = { method: method };
    if (body) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return fetch(API + path, init).then(function (res) {
      return res.json().then(null, function () { return {}; }).then(function (data) {
        return { ok: res.ok, status: res.status, data: data || {} };
      });
    });
  }

  function show(node, on) { node.hidden = !on; }
  /* The store has the signed apps switched off: the page's mentions of them go. */
  function appsOff() { $$("[data-apps]").forEach(function (n) { n.hidden = true; }); }
  function say(node, text) { node.textContent = text || ""; node.hidden = !text; }
  function enable(btn, on) { btn.setAttribute("aria-disabled", on ? "false" : "true"); }
  function enabled(btn) { return btn.getAttribute("aria-disabled") !== "true"; }
  // Restarts a one-off animation class, such as a nudge.
  function replay(node, cls) {
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  }

  function copyText(text, btn) {
    var label = $("span", btn), was = label.textContent;
    function done() {
      label.textContent = "Copied";
      btn.classList.add("is-done");
      clearTimeout(btn.copyTimer);
      btn.copyTimer = setTimeout(function () { label.textContent = was; btn.classList.remove("is-done"); }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
  }

  /* The tile's moment: it settles with a ring and a scatter of dots, in the
     app's blues and the green of success. */
  function celebrate(tile) {
    if (calm) return;
    replay(tile, "is-celebrating");
    var burst = $(".burst", tile), colours = ["var(--accent)", "var(--positive)", "#fff", "var(--blue)"];
    burst.textContent = "";
    for (var i = 0; i < 16; i++) {
      var dot = doc.createElement("i");
      dot.style.setProperty("--a", (i * 22.5 + Math.random() * 14 - 7) + "deg");
      dot.style.setProperty("--d", (88 + Math.random() * 40) + "px");
      dot.style.setProperty("--s", (4 + Math.random() * 5) + "px");
      dot.style.setProperty("--c", colours[i % colours.length]);
      dot.style.animationDelay = Math.round(Math.random() * 90) + "ms";
      burst.appendChild(dot);
    }
    setTimeout(function () { burst.textContent = ""; }, 1400);
  }

  /* ---------- screens ---------- */

  var setup = $("#setup"), bars = $("#bars"), barItems = $$("li", bars), backBtn = $("#back");
  var stepSay = $("#stepSay"), screens = {};
  $$(".screen").forEach(function (s) { screens[s.getAttribute("data-screen")] = s; });
  var ORDER = ["intro", "device", "plan", "cover", "pay", "order", "setup"];
  var NAMES = { intro: "Welcome", device: "Your device", plan: "Choose your certificate", cover: "If Apple revokes it",
                pay: "Check and pay", order: "Your certificate", setup: "Set it up" };
  // Where the on-screen Back goes. The order has none: it's been paid for.
  // From paying, an iPad goes back to the certificate: it has no protection to choose.
  var BACK = { device: "intro", plan: "device", cover: "plan", pay: "cover", setup: "order" };
  var current = null, depth = 0, guard = null;

  function go(name, how) {
    how = how || {};
    var next = screens[name];
    if (!next || name === current) return;
    var prev = current && screens[current];
    var forward = !prev || ORDER.indexOf(name) > ORDER.indexOf(current);
    current = name;

    try {
      if (how.push) history.pushState({ screen: name, depth: ++depth }, "", here());
      else if (!how.popped) history.replaceState({ screen: name, depth: depth }, "", here());
    } catch (e) {}

    var bar = +next.getAttribute("data-bar");
    barItems.forEach(function (li, i) { li.classList.toggle("is-on", i < bar); });
    backBtn.classList.toggle("is-off", !BACK[name]);
    backBtn.tabIndex = BACK[name] ? 0 : -1;
    stepSay.textContent = "Step " + bar + " of " + barItems.length + ": " + NAMES[name];

    if (prev) {
      prev.classList.remove("in-l", "in-r");
      if (calm) prev.hidden = true;
      else {
        prev.classList.add(forward ? "out-l" : "out-r");
        (function (old) {
          setTimeout(function () {
            old.classList.remove("out-l", "out-r");
            if (old !== screens[current]) old.hidden = true;
          }, 320);
        })(prev);
      }
    }
    // The first screen shown: every other one goes, the welcome included.
    if (!prev) Object.keys(screens).forEach(function (k) { screens[k].hidden = k !== name; });
    next.classList.remove("out-l", "out-r", "in-l", "in-r");
    next.hidden = false;
    if (prev && !calm) next.classList.add(forward ? "in-r" : "in-l");

    if (prev) {
      // Keep the bar in view, then hand focus to the new screen's title.
      var top = setup.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight / 3) setup.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
      var title = $(".screen-title", next);
      try { title.focus({ preventScroll: true }); } catch (e) { title.focus(); }
    }
  }

  function goBack() {
    if (depth > 0) history.back();
    else if (BACK[current]) go((guard && guard(BACK[current])) || BACK[current]);
  }
  backBtn.addEventListener("click", goBack);
  window.addEventListener("popstate", function (e) {
    var s = e.state && e.state.screen;
    if (!s || !screens[s]) return;
    depth = e.state.depth || 0;
    if (guard) s = guard(s) || s;
    go(s, { popped: true });
  });

  var hash = readHash();
  if (hash.order !== undefined) followOrder(hash.order, hash.download === "failed");
  else buying();

  /* Brought back to the page while it's still open (iOS can hand the
     profile's answer to the same tab): only what follows the # changes, and
     nothing reloads. Start again from the new address. */
  window.addEventListener("hashchange", function () {
    var next = readHash();
    if (next.udid !== undefined || next.order !== undefined || next.cancelled !== undefined) location.reload();
  });

  /* ---------- buying ---------- */

  function buying() {
    var startBtn = $("#startBtn"), closed = $("#closed");
    var tile = $("#deviceTile"), glyph = $("#deviceGlyph"), title = $("#deviceTitle"), sub = $("#deviceSub");
    var profileSteps = $("#profileSteps"), profileBtn = $("#profileBtn"), udidError = $("#udidError");
    if (ref) profileBtn.href = profileBtn.href.split("?")[0] + "?ref=" + ref;
    var pasteForm = $("#pasteForm"), pasteBtn = $("#pasteBtn"), udidField = $("#udidField"), udidInput = $("#udidInput");
    var kinds = $$("[data-kind]"), found = $("#found"), deviceUdid = $("#deviceUdid");
    var deviceNext = $("#deviceNext"), deviceAlt = $("#deviceAlt");
    var agree = $("#agree"), accept = $("#accept"), buyBtn = $("#buyBtn"), buyError = $("#buyError");
    var payLabel = $(".cta-label", buyBtn), payText = payLabel.textContent;
    var plansBox = $("#plans"), coversBox = $("#covers"), coverNote = $("#coverNote");
    var planNext = $("#planNext"), planError = $("#planError"), coverNext = $("#coverNext"), coverError = $("#coverError");
    var device = null, picked = null, busy = false, isOpen = true;
    // The store's price list, once /status has answered; and the choice from it, { plan, cover } ids.
    var plans = null, tier = savedTier();

    // iPadOS says it's a Mac, so count touch points, as site.js does.
    var ua = navigator.userAgent;
    var onIpad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    var onApple = onIpad || /iPhone|iPod/.test(ua);
    // Only the device itself can install the profile; anywhere else, paste.
    var pasting = !onApple;

    var CLOSED = {
      closed: ["Not on sale right now", "Private certificates aren't being sold at the moment. Check back soon."],
      sold_out: ["Sold out for now", "More are on the way. Check back soon."],
      busy: ["Back in a few minutes", "The last ones are in people's checkouts right now. Any that aren't paid come back within 20 minutes."],
      unavailable: ["Can't take orders right now", "Something isn't working on our side. Try again in a few minutes."],
      unreachable: ["The store can't be reached", "Check your connection, or try again in a few minutes."]
    };
    // "21 December, 00:00", in this device's time zone.
    function opening(ms) {
      var d = new Date(ms);
      try {
        return d.toLocaleDateString("en-GB", { day: "numeric", month: "long" }) + ", " +
          d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      } catch (e) { return d.toString(); }
    }
    var ERRORS = {
      bad_udid: "That UDID isn't valid. Check it, or get it again with the profile.",
      bad_plan: "That one isn't sold any more. Choose another.",
      ipad_protection: "On iPad, certificates come without paid protection. Go back and choose another.",
      kind_needed: "Choose whether it's an iPhone or an iPad.",
      unsupported_device: "Certificates are only sold for iPhone and iPad.",
      terms_needed: "Tick the box above first.",
      too_many: "Too many tries from your connection. Wait ten minutes, then try again.",
      bot_check: "Your browser couldn't be checked. Reload the page and try again. If you use a content blocker, allow challenges.cloudflare.com.",
      already_ordered: "This device already has this type of certificate from the last 30 days, and the email Stripe sent you links to it. You can still buy a different type. Can't find it? Ask on the Discord.",
      payments_unavailable: "The payment page couldn't be opened. Try again in a minute.",
      network: "The store couldn't be reached. Check your connection, then try again."
    };

    // Nothing past the welcome while the store is closed, and no paying
    // without a device, however Back and Forward land.
    guard = function (s) {
      if (!isOpen && s !== "intro") return "intro";
      if ((s === "plan" || s === "cover" || s === "pay") && !device) return "device";
      if (s === "cover" && device.kind === "ipad") return "plan";
      if ((s === "cover" || s === "pay") && plans && !chosen()) return "plan";
      if (s === "order" || s === "setup") return "intro";
      return null;
    };

    function showClosed(reason, opensAt) {
      var text = CLOSED[reason] || CLOSED.unavailable;
      if (reason === "closed" && opensAt > Date.now()) {
        text = ["Sold out until " + opening(opensAt), "Certificates are back in stock then. This page opens by itself."];
        // Opens when the store does, give or take this device's clock.
        setTimeout(function () { location.reload(); }, Math.min(opensAt - Date.now() + 3000, 2147483647));
      }
      isOpen = false;
      $("#closedTitle").textContent = text[0];
      $("#closedText").textContent = text[1];
      show(closed, true);
      show(startBtn, false);
      if (current !== "intro") go("intro");
    }

    /* ----- the device ----- */

    function deviceView() {
      var has = !!device;
      var kind = has ? device.kind : pasting ? picked : onIpad ? "ipad" : "iphone";
      glyph.setAttribute("href", "assets/icons.svg#" + (kind === "ipad" ? "tablet" : "phone"));
      tile.classList.toggle("is-found", has);

      show(found, has);
      show(profileSteps, !has && !pasting);
      show(pasteForm, !has && pasting);
      show(profileBtn, !has && !pasting);
      show(pasteBtn, !has && pasting);
      show(deviceNext, has);

      if (has) {
        title.textContent = kindName(device.kind) + (device.via === "paste" ? " added" : " found");
        sub.textContent = "The certificate will be made for this " + kindName(device.kind) + ", and works on it alone.";
        deviceUdid.textContent = device.udid;
        deviceAlt.textContent = "Not this device? Change it";
      } else if (!pasting) {
        title.textContent = "Find your device";
        sub.textContent = "A certificate is made for one device, by its UDID. A small profile reads it for you.";
        deviceAlt.textContent = "Paste the UDID instead";
      } else {
        title.textContent = "Find your device";
        sub.textContent = onApple
          ? "Paste the UDID, and say which device it is."
          : "Paste the UDID of the iPhone or iPad the certificate is for. Or open this page in Safari on it, to read it automatically.";
        deviceAlt.textContent = "Use the profile instead";
      }
      show(deviceAlt, has || onApple);
      checkPaste();
    }

    function setDevice(d) {
      device = d;
      try { sessionStorage.setItem(DEVICE_KEY, JSON.stringify(d)); } catch (e) {}
      say(udidError, "");
      deviceView();
      planView();
      payView();
    }
    function savedDevice() {
      try {
        var d = JSON.parse(sessionStorage.getItem(DEVICE_KEY) || "null");
        if (d && normaliseUdid(d.udid) === d.udid && (d.kind === "iphone" || d.kind === "ipad")) return d;
      } catch (e) {}
      return null;
    }

    function pick(kind) {
      picked = kind;
      kinds.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-kind") === kind ? "true" : "false"); });
      if (pasting && !device) glyph.setAttribute("href", "assets/icons.svg#" + (kind === "ipad" ? "tablet" : "phone"));
      checkPaste();
    }
    // The field ticks itself as soon as what's in it is a UDID.
    function checkPaste() {
      var ok = !!normaliseUdid(udidInput.value);
      udidField.classList.toggle("is-valid", ok);
      if (ok) udidField.classList.remove("is-invalid");
      enable(pasteBtn, ok && !!picked);
    }

    pick(onIpad ? "ipad" : onApple ? "iphone" : null);
    kinds.forEach(function (b) {
      b.addEventListener("click", function () { pick(b.getAttribute("data-kind")); say(udidError, ""); });
    });
    udidInput.addEventListener("input", function () { checkPaste(); say(udidError, ""); });
    udidInput.addEventListener("blur", function () {
      udidField.classList.toggle("is-invalid", !!udidInput.value.trim() && !normaliseUdid(udidInput.value));
    });
    pasteForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var udid = normaliseUdid(udidInput.value);
      if (!udid) {
        say(udidError, udidInput.value.trim()
          ? "That isn't a UDID. It's 25 characters with a dash after the first 8 (00008130-…), or 40 on older devices."
          : "Paste the UDID first.");
        udidField.classList.toggle("is-invalid", !!udidInput.value.trim());
        replay(udidField, "is-nudged");
        udidInput.focus();
      } else if (!picked) {
        say(udidError, "Choose iPhone or iPad.");
        replay($(".kinds"), "is-nudged");
      } else {
        setDevice({ udid: udid, kind: picked, model: null, via: "paste" });
      }
    });

    deviceAlt.addEventListener("click", function () {
      say(udidError, "");
      if (device) {
        device = null;
        try { sessionStorage.removeItem(DEVICE_KEY); } catch (e) {}
        udidInput.value = "";
        pasting = !onApple;
      } else {
        pasting = !pasting;
      }
      deviceView();
      if (pasting) udidInput.focus();
    });
    startBtn.addEventListener("click", function () { go("device", { push: true }); });
    deviceNext.addEventListener("click", function () { go("plan", { push: true }); });

    /* ----- the certificate: its plan, then what happens if Apple revokes it ----- */

    var PLAN_SAYS = {
      basic: "Signs any app. Comes without PPQless protection.",
      ppqless: "Less likely to be revoked, and Apple doesn't see which apps you use.",
      jit_ppqless: "Everything PPQless has, plus a JIT certificate for apps such as emulators."
    };
    function coverTitle(c) {
      if (!c.replace) return "None";
      if (c.replace === "once") return "A year, once";
      return (c.replace.days > 365 ? "A year" : c.replace.days + " days") + (c.replace.once ? ", once" : "");
    }
    function coverText(c) {
      if (!c.replace) return "Not replaced if it's revoked";
      if (c.replace === "once") return "Replaced free the first time it's revoked";
      if (c.replace.once) return "Replaced free the first time, if revoked within " + c.replace.days + " days";
      return c.replace.days > 365 ? "Replaced free whenever it's revoked" : "Replaced free if revoked within " + c.replace.days + " days";
    }

    function kindNow() { return device ? device.kind : onIpad ? "ipad" : "iphone"; }
    function findPlan(id) { return (plans || []).filter(function (p) { return p.id === id; })[0] || null; }
    // An iPad gets the plan's included protection only.
    function coversOf(plan) {
      var ipad = kindNow() === "ipad";
      return plan.covers.filter(function (c) { return !ipad || c.ipad; });
    }
    function openOf(list) { return list.filter(function (c) { return c.open; }); }
    // The choice, as the price list has it; null if there's none (or it isn't sold).
    function chosen() {
      var plan = tier && findPlan(tier.plan);
      var cover = plan && coversOf(plan).filter(function (c) { return c.id === tier.cover; })[0];
      return cover ? { plan: plan, cover: cover } : null;
    }
    function setTier(t) {
      tier = t;
      try { sessionStorage.setItem(TIER_KEY, JSON.stringify(t)); } catch (e) {}
    }
    function savedTier() {
      try {
        var t = JSON.parse(sessionStorage.getItem(TIER_KEY) || "null");
        if (t && typeof t.plan === "string" && typeof t.cover === "string") return t;
      } catch (e) {}
      return null;
    }
    // A plan, with its first protection that can be bought (its included one, mostly).
    function pickPlan(plan) {
      var list = coversOf(plan), open = openOf(list);
      setTier({ plan: plan.id, cover: (open[0] || list[0]).id });
    }

    // A certificate's row says its price, from its cheapest cover's; a
    // protection's doesn't (its step's Total does), only what the offer takes
    // off. Either says when it's sold out.
    function choiceRow(name, value, title, text, price, cover, on, off) {
      var row = doc.createElement("label"), input = doc.createElement("input");
      var words = doc.createElement("span"), b = doc.createElement("b"), cost = doc.createElement("span");
      row.className = "choice" + (on ? " is-on" : "") + (off ? " is-off" : "");
      input.type = "radio";
      input.name = name;
      input.value = value;
      input.checked = on;
      input.disabled = off;
      words.className = "choice-text";
      b.textContent = title;
      words.appendChild(b);
      words.appendChild(doc.createTextNode(text));
      cost.className = "choice-price";
      cost.textContent = off ? "Sold out" : price || "";
      var less = off ? "" : offOf(cover);
      if (less && price) {
        var offer = doc.createElement("span");
        offer.className = "choice-offer";
        offer.appendChild(wasNode(cover));
        offer.appendChild(tagNode(less));
        cost.appendChild(offer);
      } else if (less) {
        b.appendChild(tagNode(less));
      }
      row.appendChild(input);
      row.appendChild(words);
      if (off || price) row.appendChild(cost);
      return row;
    }

    function planView() {
      if (!plans) return;
      // Nothing chosen yet, or what was chosen can't be bought now: the same
      // plan with what it can have, else the first plan that can be bought.
      var c = chosen();
      if (!c || !c.cover.open) {
        var plan = c ? c.plan : findPlan(tier && tier.plan);
        if (!plan || !openOf(coversOf(plan)).length) {
          plan = plans.filter(function (p) { return openOf(coversOf(p)).length; })[0] || plans[0];
        }
        if (plan) pickPlan(plan);
        c = chosen();
      }
      var ipad = kindNow() === "ipad";
      plansBox.textContent = "";
      plans.forEach(function (p) {
        var list = coversOf(p), open = openOf(list), pool = open.length ? open : list;
        var least = pool.reduce(function (a, b) { return b.price < a.price ? b : a; });
        plansBox.appendChild(choiceRow("plan", p.id, p.name, PLAN_SAYS[p.id] || "",
          (pool.length > 1 ? "from " : "") + euros(least.price), least, !!c && c.plan === p, !open.length));
      });
      show(coverNote, ipad);
      enable(planNext, !!(c && c.cover.open));
      // An iPad has nothing more to choose, so its price is final here.
      planNext.textContent = c && ipad ? "Continue · " + euros(c.cover.price) : "Continue";

      coversBox.textContent = "";
      if (c && !ipad) {
        coversOf(c.plan).forEach(function (x) {
          coversBox.appendChild(choiceRow("cover", x.id, coverTitle(x), coverText(x), null, x, x === c.cover, !x.open));
        });
        $("#coverSub").textContent = "Apple can revoke any certificate. Choose whether your " + c.plan.name +
          " certificate is replaced free, and for how long.";
      }
      enable(coverNext, !!(c && c.cover.open));
      priceIn($("#coverTotal"), c && c.cover);
    }
    // Keeps the keyboard where it was, since a choice redraws the rows.
    function refocus(box) {
      var input = box.querySelector("input:checked");
      if (input) input.focus();
    }
    plansBox.addEventListener("change", function (e) {
      var plan = findPlan(e.target.value);
      if (!plan) return;
      pickPlan(plan);
      say(planError, "");
      planView();
      payView();
      refocus(plansBox);
    });
    coversBox.addEventListener("change", function (e) {
      if (!tier) return;
      setTier({ plan: tier.plan, cover: e.target.value });
      say(coverError, "");
      planView();
      payView();
      refocus(coversBox);
    });
    planNext.addEventListener("click", function () {
      var c = chosen();
      if (!c || !c.cover.open) return;
      payView();
      go(kindNow() === "ipad" ? "pay" : "cover", { push: true });
    });
    coverNext.addEventListener("click", function () {
      var c = chosen();
      if (!c || !c.cover.open) return;
      payView();
      go("pay", { push: true });
    });

    /* ----- the bot check: Cloudflare Turnstile, when the store asks for it ----- */

    // Loaded once the store has given its key and there's a device to pay for,
    // so it never runs for people only looking. Invisible unless Cloudflare
    // wants a click, which it then shows above the button.
    var bot = { key: null, enforced: true, started: false, id: null, token: "", failed: false, waiting: [] };
    function botMaybe() {
      if (bot.started || !bot.key || !device) return;
      bot.started = true;
      window.onTurnstile = function () {
        try {
          bot.id = window.turnstile.render("#botCheck", {
            sitekey: bot.key, action: "checkout", appearance: "interaction-only", theme: "auto",
            callback: function (t) { bot.token = t; bot.failed = false; botFlush(t); },
            "expired-callback": function () { bot.token = ""; },
            "error-callback": function () { bot.failed = true; botFlush(""); }
          });
        } catch (e) { bot.failed = true; botFlush(""); }
      };
      var s = doc.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstile";
      s.async = true;
      s.onerror = function () { bot.failed = true; botFlush(""); };
      doc.head.appendChild(s);
    }
    function botFlush(t) {
      var w = bot.waiting;
      bot.waiting = [];
      w.forEach(function (f) { f(t); });
    }
    // The token for one checkout: now if there's one, else once the check is
    // done (or has given up: the store then says why). While the store only
    // watches the check, it isn't worth more than a moment's wait.
    function botToken() {
      if (!bot.key) return Promise.resolve(undefined);
      botMaybe();
      if (bot.token) return Promise.resolve(bot.token);
      if (bot.failed) return Promise.resolve("");
      return new Promise(function (resolve) {
        var done = false;
        function once(t) { if (!done) { done = true; resolve(t); } }
        bot.waiting.push(once);
        setTimeout(function () { once(""); }, bot.enforced ? 60000 : 3000);
      });
    }
    // A token works once: get a fresh one for the next try.
    function botReset() {
      bot.token = "";
      bot.failed = false;
      if (bot.id !== null && window.turnstile) {
        try { window.turnstile.reset(bot.id); } catch (e) {}
      }
    }

    /* ----- check and pay ----- */

    function payView() {
      if (!device) return;
      botMaybe();
      var c = chosen(), cover = $("#sumCover"), says = c ? replaceSays(c.cover.replace, device.kind) : null;
      $("#sumDevice").textContent = kindName(device.kind) + " · …" + device.udid.slice(-6);
      $("#sumPlan").textContent = c ? c.plan.name : "…";
      $("#sumGet").textContent = c && c.plan.developer ? "Distribution and JIT certificates" : "Certificate and profile";
      cover.textContent = !c ? "…" : says || "No replacement";
      cover.classList.toggle("is-warn", !!c && !says);
      var less = c ? offOf(c.cover) : "";
      show($("#sumOfferRow"), !!less);
      if (less) $("#sumOffer").textContent = "−" + euros(c.cover.was - c.cover.price) + " (" + less + ")";
      priceIn($("#sumTotal"), c && c.cover);
      // How many of the chosen one are left, as the store counts them.
      var left = c && typeof c.cover.left === "number" ? c.cover.left : 0;
      $("#leftText").textContent = left === 1 ? "Only 1 left" : "Only " + left + " left";
      show($("#leftNote"), left > 0);
      if (c) payText = "Pay " + euros(c.cover.price);
      if (!busy) payLabel.textContent = payText;
    }

    accept.addEventListener("change", function () {
      agree.classList.toggle("is-on", accept.checked);
      enable(buyBtn, accept.checked);
      if (accept.checked) say(buyError, "");
    });
    buyBtn.addEventListener("click", function () {
      if (busy) return;
      if (!device) return go("device");
      var c = chosen();
      if (!c) return go("plan");
      if (!accept.checked) {
        say(buyError, ERRORS.terms_needed);
        replay(agree, "is-nudged");
        return;
      }
      busy = true;
      buyBtn.classList.add("is-busy");
      payLabel.textContent = bot.key && !bot.token ? "Checking your browser…" : "Opening checkout…";
      say(buyError, "");
      botToken().then(function (token) {
        payLabel.textContent = "Opening checkout…";
        return api("POST", "/checkout", { udid: device.udid, kind: device.kind, model: device.model || undefined,
                                          plan: c.plan.id, protection: c.cover.id,
                                          ref: ref || undefined, test: test || undefined,
                                          accept: true, turnstile: token || undefined });
      }).then(function (r) {
          botReset();
          if (r.ok && r.data.url) {
            location.href = r.data.url;
            return;
          }
          var code = r.data.error;
          if (code === "sold_out" || code === "busy" || code === "bad_plan") gone(code);
          else if (CLOSED[code]) showClosed(code);
          else say(buyError, ERRORS[code] || ERRORS.payments_unavailable);
          ready();
        }, function () {
          botReset();
          say(buyError, ERRORS.network);
          ready();
        });
    });
    // This certificate can't be bought right now: if others can, back to
    // choosing; its protection, if the certificate itself still can be.
    function gone(code) {
      var was = tier && tier.plan;
      loadStatus().then(function () {
        if (!isOpen) return;
        var back = device.kind !== "ipad" && tier && tier.plan === was ? "cover" : "plan";
        go(back);
        say(back === "cover" ? coverError : planError, code === "busy"
          ? "The last of that one are in other people's checkouts right now. Choose another, or try again in a few minutes."
          : code === "bad_plan" ? ERRORS.bad_plan : "That one has just sold out. Choose another.");
      });
    }
    function ready() {
      busy = false;
      buyBtn.classList.remove("is-busy");
      payLabel.textContent = payText;
    }
    // Back from Stripe with the browser's Back button: the page comes back as
    // it was left, mid-way through opening the payment page.
    window.addEventListener("pageshow", function (e) { if (e.persisted) ready(); });

    /* ----- where to start ----- */

    var first = "intro";
    if (hash.udid === "failed") {
      say(udidError, "The profile's answer couldn't be read. Try again, or paste the UDID.");
      first = "device";
    } else if (hash.udid !== undefined) {
      var udid = normaliseUdid(hash.udid), kind = kindOfModel(hash.model);
      first = "device";
      if (!udid) {
        say(udidError, "The profile's answer couldn't be read. Try again, or paste the UDID.");
      } else if (kind === "other") {
        say(udidError, ERRORS.unsupported_device);
      } else if (kind) {
        setDevice({ udid: udid, kind: kind, model: hash.model, via: "profile" });
      } else {
        // A UDID without a model: ask which kind of device it is.
        pasting = true;
        udidInput.value = udid;
      }
    } else {
      var saved = savedDevice();
      if (saved) setDevice(saved);
      // Back from Stripe without paying: straight back to paying.
      if (hash.cancelled !== undefined && device) {
        show($("#cancelNote"), true);
        first = tier ? "pay" : "plan";
      }
    }
    deviceView();
    if (hash.udid !== undefined || hash.cancelled !== undefined) setHash("");
    setup.classList.add("is-first");
    go(first);

    function loadStatus() {
      return api("GET", "/status?v=2" + (test ? "&test=" + encodeURIComponent(test) : "")).then(function (r) {
        if (r.ok && r.data.test && !$("#testNote")) {
          var note = doc.createElement("p");
          note.id = "testNote";
          note.className = "dock-note is-calm is-line";
          note.textContent = "Test link: the store acts as if WSF had stock. Issuing still needs a real top-up.";
          $("#closed").parentNode.insertBefore(note, $("#closed"));
        }
        if (r.ok && r.data.turnstile && !bot.key) {
          bot.key = String(r.data.turnstile);
          bot.enforced = r.data.turnstileEnforced !== false;
          botMaybe();
        }
        if (r.ok && r.data.apps === false) appsOff();
        if (r.ok && r.data.plans && r.data.plans.length) {
          plans = r.data.plans;
          planView();
          payView();
        }
        if (!(r.ok && r.data.open)) showClosed(r.ok ? r.data.reason : "unavailable", r.ok ? +r.data.opensAt || 0 : 0);
      }, function () { showClosed("unreachable"); });
    }
    loadStatus();
  }

  /* ---------- an order ---------- */

  function followOrder(id, downloadFailed) {
    var tile = $("#orderTile"), title = $("#orderTitle"), msg = $("#orderMsg"), steps = $("#orderSteps");
    var readyBox = $("#orderReady"), zip = $("#zipLink"), zipAgain = $("#zipAgain"), toSetup = $("#toSetup");
    var retry = $("#orderRetry"), again = $("#orderAgain"), help = $("#orderHelp"), keep = $("#keepNote");
    var WORKING = { unpaid: 1, paid: 1, issuing: 1 };
    var last = null, started = 0, misses = 0, timer = 0, watched = false, celebrated = false, downloaded = false;
    var appsTimer = 0;

    guard = function (s) { return s === "order" || s === "setup" ? null : "order"; };
    doc.title = "Your certificate · SideInstaller";
    zip.href = zipAgain.href = API + "/order/" + encodeURIComponent(id) + "/zip";
    setup.classList.add("is-first");
    go("order");

    function date(ms) {
      var d = new Date(ms);
      try { return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return d.toDateString(); }
    }
    function moment(ms) {
      var d = new Date(ms);
      try { return d.toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }); } catch (e) { return d.toString(); }
    }

    /* The install buttons, for 24 hours after issue (the store says until
       when); after that, a line saying they've gone. */
    function drawApps(o) {
      var a = o.status === "ready" ? o.apps : null;
      if (o.status === "ready" && a === null) appsOff();
      var live = !!(a && a.list && a.until > Date.now());
      clearTimeout(appsTimer);
      show($("#orderApps"), live);
      show($("#appsExpired"), !!a && !live);
      if (!live) return;
      $$(".signed-row", $("#orderApps")).forEach(function (row) {
        var app = a.list.filter(function (x) { return x.id === row.getAttribute("data-app"); })[0];
        show(row, !!app);
        if (app) row.querySelector(".signed-get").href = app.install;
      });
      // Reopened by hand, they last until another time than 24 hours after issue.
      var usual = o.issuedAt && Math.abs(a.until - o.issuedAt - 864e5) < 6e4;
      $("#appsUntil").textContent = (usual ? "They work for 24 hours after the certificate was issued, until " : "They work until ") +
        moment(a.until) + ". Open them on the " + kindName(o.kind) + " it's for.";
      appsTimer = setTimeout(function () { drawApps(o); }, Math.min(a.until - Date.now() + 1000, 2147483647));
    }

    var TITLES = {
      unpaid: "Confirming your payment", paid: "Issuing your certificate", issuing: "Issuing your certificate",
      ready: "It's ready", refunded: "Refunded", failed: "We're on it", expired: "Checkout expired",
      disputed: "Payment disputed", missing: "Order not found"
    };
    function message(o) {
      var device = "the " + kindName(o.kind) + " whose UDID ends in " + o.udidEnd;
      switch (o.status) {
        case "unpaid": return "This only takes a few seconds.";
        case "paid":
        case "issuing":
          return o.slow
            ? "This is taking longer than usual. You can close this page: the link in Stripe's email brings you back. If the certificate can't be issued, you're refunded in full automatically."
            : "For " + device + ". Usually a few seconds.";
        case "ready": return (o.planName ? o.planName + " certificate, issued for " : "Issued for ") + device + ".";
        case "refunded":
          if (o.refundReason === "duplicate") return "This device already had a certificate from an earlier order, so this payment was refunded in full. The email Stripe sent for that order links to it.";
          if (o.refundReason === "registered") return "This device already has an active certificate, so a new one can't be issued until that one expires or is revoked. Your payment was refunded in full. It can take 5 to 10 days to show on your statement.";
          if (o.refundReason === "failed") return "The certificate couldn't be issued, so your payment was refunded in full. It can take 5 to 10 days to show on your statement.";
          return "This order was refunded in full.";
        case "failed": return "Something went wrong with this order. It's been flagged to be sorted out by hand, and you'll get the certificate or a full refund. Questions? Ask on the Discord with the email you paid with, never this page's address.";
        case "expired": return "This checkout expired before it was paid, so nothing was charged.";
        case "disputed": return "The payment for this order is disputed, so its certificate can't be downloaded here.";
        default: return "There's no order at this address. Check that you opened the whole link from Stripe's email.";
      }
    }

    function buttons(which) {
      show(retry, which.indexOf("retry") > -1);
      show(again, which.indexOf("again") > -1);
      show(help, which.indexOf("help") > -1);
    }

    function draw(o) {
      last = o;
      var s = o.status, working = !!WORKING[s], isReady = s === "ready";
      if (working) watched = true;

      tile.classList.toggle("is-working", working);
      tile.classList.toggle("is-done", isReady);
      tile.classList.toggle("is-warn", !working && !isReady);
      $("#orderGlyph").setAttribute("href", "assets/icons.svg#" + (s === "refunded" ? "again" : working ? "file" : "info"));
      title.textContent = TITLES[s] || TITLES.missing;
      say(msg, message(o));

      // Each step says what's happening, or what has happened.
      show(steps, working);
      var done = s === "unpaid" ? 0 : 1;
      $$("li", steps).forEach(function (li, i) {
        var now = i === done;
        li.classList.toggle("is-done", i < done);
        li.classList.toggle("is-now", now);
        $(".check-text", li).textContent = li.getAttribute(i < done ? "data-done" : now ? "data-now" : "data-wait");
      });

      show(readyBox, isReady);
      drawApps(o);
      show(keep, isReady);
      show(zip, isReady && !downloaded);
      show(toSetup, isReady && downloaded);
      show(zipAgain, isReady && downloaded);
      buttons(s === "expired" || s === "missing" ? ["again"] : s === "failed" || s === "disputed" || s === "refunded" ? ["help"] : []);

      if (isReady) {
        $("#password").textContent = o.password;
        $$(".pw").forEach(function (c) { c.textContent = o.password; });
        var r = o.replace, cover = !r || o.kind === "ipad" ? ""
          : r === "once" ? " Replaced free once if Apple revokes it."
          : r.once ? " Replaced free once if Apple revokes it before " + date(o.issuedAt + r.days * 864e5) + "."
          : r.days > 365 ? " Replaced free whenever Apple revokes it."
          : " Replaced free if Apple revokes it before " + date(o.issuedAt + r.days * 864e5) + ".";
        $("#validity").textContent = "Valid until " + date(o.validUntil) + "." + cover;
        $$("[data-dev]").forEach(function (n) { show(n, !!o.developer); });
        if (!celebrated && (watched || Date.now() - o.issuedAt < FRESH_MS)) celebrate(tile);
        celebrated = true;
        if (downloadFailed) {
          show($("#downloadError"), true);
          downloadFailed = false;
          setHash("#order=" + id);
        }
      }
    }

    /* Still working after ten minutes, or the store didn't answer: say so,
       keep what was last known, and check again on request. */
    function stuck(text, extra) {
      say(msg, text);
      buttons(["retry"].concat(extra || []));
    }

    function check() {
      clearTimeout(timer);
      api("GET", "/order/" + encodeURIComponent(id)).then(function (r) {
        if (r.status === 404) return draw({ status: "missing" });
        if (!r.ok) return miss();
        misses = 0;
        draw(r.data);
        if (!WORKING[r.data.status]) return;
        if (Date.now() - started < POLL_FOR_MS) timer = setTimeout(check, POLL_MS);
        else stuck("Still working on it. You can close this page: the link in Stripe's email brings you back. If the certificate can't be issued, you're refunded in full automatically.", ["help"]);
      }, miss);
    }
    function miss() {
      misses++;
      if (misses < 4) timer = setTimeout(check, POLL_MS * misses);
      else stuck(last ? "The store isn't answering right now. Your order is safe: check again in a minute." :
                        "The store can't be reached. Check your connection, then try again.");
    }
    function start() {
      started = Date.now();
      misses = 0;
      check();
    }
    retry.addEventListener("click", function () {
      buttons([]);
      say(msg, "Checking…");
      start();
    });

    // Once the download has started, the next thing to do is set it up.
    zip.addEventListener("click", function () {
      say($("#downloadError"), "");
      setTimeout(function () {
        downloaded = true;
        show(zip, false);
        show(toSetup, true);
        show(zipAgain, true);
      }, 700);
    });
    toSetup.addEventListener("click", function () { go("setup", { push: true }); });
    $("#copyPassword").addEventListener("click", function () { copyText($("#password").textContent, this); });

    setUp();
    if (!ORDER_ID.test(id)) draw({ status: "missing" });
    else {
      title.textContent = "Looking up your order";
      tile.classList.add("is-working");
      start();
    }
  }

  /* ---------- setting it up ---------- */

  function setUp() {
    var tile = $("#setupTile"), todo = $$("#todo button"), doneBtn = $("#doneBtn");
    var allDone = false;

    function count() { return todo.filter(function (b) { return b.getAttribute("aria-checked") === "true"; }).length; }
    todo.forEach(function (b) {
      b.addEventListener("click", function () {
        b.setAttribute("aria-checked", b.getAttribute("aria-checked") === "true" ? "false" : "true");
        enable(doneBtn, count() === todo.length);
      });
    });

    doneBtn.addEventListener("click", function () {
      if (allDone) { location.href = "index.html"; return; }
      if (!enabled(doneBtn)) {
        var next = todo.filter(function (b) { return b.getAttribute("aria-checked") !== "true"; })[0];
        if (next) replay(next, "is-nudged");
        return;
      }
      allDone = true;
      tile.classList.add("is-done");
      celebrate(tile);
      bars.classList.add("is-complete");
      $("#setupTitle").textContent = "You're all set";
      $("#setupSub").textContent = "Enjoy your apps. For a year you can download the certificate again from this page, so keep its address, and keep it to yourself.";
      show($("#todo"), false);
      show($("#allSet"), true);
      doneBtn.textContent = "Back to SideInstaller";
      $("#setupHelp").textContent = "Questions? Ask on Discord";
    });
    $("#copyLink").addEventListener("click", function () { copyText(location.href, this); });
  }
})();
