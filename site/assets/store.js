/* sideinstaller.net: the private-certificate store (certificate.html).

   It talks to the store's API, whose address is in the page's store-api meta
   tag: GET /status and POST /checkout to buy, GET /order/:id to follow an
   order, and plain links to the UDID profile and to the certificate's zip.
   What the page shows depends on what follows the # in its address:

     #udid=…&model=…   back from the UDID profile
     #udid=failed      the profile's answer couldn't be read
     #cancelled        back from Stripe's checkout without paying
     #order=…          an order, after paying or from Stripe's email
                       (&download=failed when its download didn't work)

   An order's id is all it takes to download its certificate, so it only ever
   travels after the #, which browsers don't send to servers. The UDID is
   kept for this tab only, and taken out of the address once read. */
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
  var DEVICE_KEY = "si-store-device";
  // An order is followed every 3 seconds for 10 minutes, then on request.
  var POLL_MS = 3000, POLL_FOR_MS = 10 * 60 * 1000;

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
  function setHash(hash) {
    try { history.replaceState(null, "", location.pathname + location.search + hash); } catch (e) {}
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
  function say(node, text) { node.textContent = text || ""; node.hidden = !text; }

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
    var closed = $("#closed"), buy = $("#buy");
    var profileWay = $("#profileWay"), elsewhere = $("#elsewhere"), udidError = $("#udidError");
    var empty = $("#deviceEmpty"), paste = $("#paste"), pasteForm = $("#pasteForm");
    var udidInput = $("#udidInput"), pasteError = $("#pasteError"), kinds = $$("[data-kind]");
    var card = $("#deviceCard"), deviceName = $("#deviceName"), deviceUdid = $("#deviceUdid");
    var coverIphone = $("#coverIphone"), coverIpad = $("#coverIpad");
    var accept = $("#accept"), buyBtn = $("#buyBtn"), buyError = $("#buyError");
    var payLabel = buyBtn.textContent;
    var device = null, picked = null, busy = false;

    // iPadOS says it's a Mac, so count touch points, as site.js does.
    var ua = navigator.userAgent;
    var onIpad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    var onApple = onIpad || /iPhone|iPod/.test(ua);

    var CLOSED = {
      closed: ["Not on sale right now", "Private certificates aren't being sold at the moment. Check back soon."],
      sold_out: ["Sold out for now", "More are on the way. Check back soon."],
      unavailable: ["Can't take orders right now", "Something isn't working on our side. Try again in a few minutes."],
      unreachable: ["The store can't be reached", "Check your connection, or try again in a few minutes."]
    };
    var ERRORS = {
      bad_udid: "That UDID isn't valid. Check it, or get it again with the profile.",
      kind_needed: "Choose whether it's an iPhone or an iPad.",
      unsupported_device: "Certificates are only sold for iPhone and iPad.",
      terms_needed: "Tick the box above first.",
      too_many: "Too many tries from your connection. Wait ten minutes, then try again.",
      already_ordered: "This device already has a certificate from the last 30 days. The email Stripe sent you links to it. Can't find it? Ask on the Discord.",
      payments_unavailable: "The payment page couldn't be opened. Try again in a minute.",
      network: "The store couldn't be reached. Check your connection, then try again."
    };

    function showClosed(reason) {
      var text = CLOSED[reason] || CLOSED.unavailable;
      $("#closedTitle").textContent = text[0];
      $("#closedText").textContent = text[1];
      show(closed, true);
      show(buy, false);
    }

    function pick(kind) {
      picked = kind;
      kinds.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-kind") === kind ? "true" : "false"); });
    }

    function setDevice(d) {
      device = d;
      try { sessionStorage.setItem(DEVICE_KEY, JSON.stringify(d)); } catch (e) {}
      deviceName.textContent = kindName(d.kind);
      deviceUdid.textContent = d.udid;
      show(empty, false);
      show(card, true);
      show(coverIphone, d.kind === "iphone");
      show(coverIpad, d.kind === "ipad");
      say(buyError, "");
    }
    function clearDevice() {
      device = null;
      try { sessionStorage.removeItem(DEVICE_KEY); } catch (e) {}
      show(card, false);
      show(empty, true);
      show(coverIphone, true);
      show(coverIpad, true);
    }
    function savedDevice() {
      try {
        var d = JSON.parse(sessionStorage.getItem(DEVICE_KEY) || "null");
        if (d && normaliseUdid(d.udid) === d.udid && (d.kind === "iphone" || d.kind === "ipad")) return d;
      } catch (e) {}
      return null;
    }

    // Only the device itself can install the profile; anywhere else, paste.
    if (!onApple) {
      show(profileWay, false);
      show(elsewhere, true);
      paste.open = true;
    }
    pick(onIpad ? "ipad" : onApple ? "iphone" : null);

    kinds.forEach(function (b) {
      b.addEventListener("click", function () { pick(b.getAttribute("data-kind")); say(pasteError, ""); });
    });
    pasteForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var udid = normaliseUdid(udidInput.value);
      if (!udid) {
        say(pasteError, "That isn't a UDID. It's 25 characters with a dash after the first 8 (00008130-…), or 40 on older devices.");
        udidInput.focus();
      } else if (!picked) {
        say(pasteError, "Choose iPhone or iPad.");
      } else {
        say(pasteError, "");
        say(udidError, "");
        setDevice({ udid: udid, kind: picked, model: null });
      }
    });
    $("#deviceChange").addEventListener("click", function () {
      clearDevice();
      udidInput.value = "";
      (onApple ? $("#profileWay a") : udidInput).focus();
    });

    accept.addEventListener("change", function () { if (accept.checked) say(buyError, ""); });
    buyBtn.addEventListener("click", function () {
      if (busy) return;
      if (!device) {
        say(buyError, "Get your device's UDID first, in step 1.");
        return;
      }
      if (!accept.checked) {
        say(buyError, ERRORS.terms_needed);
        accept.focus();
        return;
      }
      busy = true;
      buyBtn.disabled = true;
      buyBtn.textContent = "Opening the payment page…";
      say(buyError, "");
      api("POST", "/checkout", { udid: device.udid, kind: device.kind, model: device.model || undefined, accept: true })
        .then(function (r) {
          if (r.ok && r.data.url) {
            location.href = r.data.url;
            return;
          }
          var code = r.data.error;
          if (CLOSED[code]) showClosed(code);
          else say(buyError, ERRORS[code] || ERRORS.payments_unavailable);
          ready();
        }, function () {
          say(buyError, ERRORS.network);
          ready();
        });
    });
    function ready() {
      busy = false;
      buyBtn.disabled = false;
      buyBtn.textContent = payLabel;
    }
    // Back from Stripe with the browser's Back button: the page comes back as
    // it was left, mid-way through opening the payment page.
    window.addEventListener("pageshow", function (e) { if (e.persisted) ready(); });

    // Where the device comes from: the profile's answer, or earlier in this tab.
    if (hash.udid === "failed") {
      say(udidError, "The profile's answer couldn't be read. Try again, or paste the UDID.");
      paste.open = true;
    } else if (hash.udid !== undefined) {
      var udid = normaliseUdid(hash.udid), kind = kindOfModel(hash.model);
      if (!udid) {
        say(udidError, "The profile's answer couldn't be read. Try again, or paste the UDID.");
        paste.open = true;
      } else if (kind === "other") {
        say(udidError, ERRORS.unsupported_device);
      } else if (kind) {
        setDevice({ udid: udid, kind: kind, model: hash.model });
      } else {
        // A UDID without a model: ask which kind of device it is.
        udidInput.value = udid;
        paste.open = true;
      }
    } else {
      var saved = savedDevice();
      if (saved) setDevice(saved);
    }
    show($("#cancelNote"), hash.cancelled !== undefined);
    if (hash.udid !== undefined || hash.cancelled !== undefined) setHash("");

    api("GET", "/status").then(function (r) {
      if (!(r.ok && r.data.open)) showClosed(r.ok ? r.data.reason : "unavailable");
    }, function () { showClosed("unreachable"); });
  }

  /* ---------- an order ---------- */

  function followOrder(id, downloadFailed) {
    var steps = $("#orderSteps"), msg = $("#orderMsg"), actions = $("#orderActions");
    var retry = $("#orderRetry"), again = $("#orderAgain"), help = $("#orderHelp");
    var readyBox = $("#orderReady"), after = $("#orderAfter");
    var WORKING = { unpaid: 1, paid: 1, issuing: 1 };
    var last = null, started = 0, misses = 0, timer = 0;

    show($("#storeLead"), false);
    show($("#buy"), false);
    show($("#order"), true);
    doc.title = "Your certificate · SideInstaller";
    $("#zipLink").href = API + "/order/" + encodeURIComponent(id) + "/zip";

    function date(ms) {
      var d = new Date(ms);
      try { return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return d.toDateString(); }
    }

    function message(o) {
      var device = "the " + kindName(o.kind) + " whose UDID ends in " + o.udidEnd;
      switch (o.status) {
        case "unpaid": return "Confirming your payment…";
        case "paid":
        case "issuing":
          return o.slow
            ? "This is taking longer than usual. You can close this page: the link in Stripe's email brings you back. If the certificate can't be issued, you're refunded in full automatically."
            : "For " + device + ". It usually takes a few seconds.";
        case "ready": return "Issued for " + device + ".";
        case "refunded":
          if (o.refundReason === "duplicate") return "This device already had a certificate from an earlier order, so this payment was refunded in full. The email Stripe sent for that order links to it.";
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
      show(actions, which.length > 0);
    }

    function draw(o) {
      last = o;
      var s = o.status, done = s === "ready" ? 2 : s === "paid" || s === "issuing" ? 1 : 0;
      var going = s === "ready" || !!WORKING[s];
      $("#storeTitle").textContent = going ? "Your certificate" : "Your order";
      show(steps, going);
      // Each step says what's happening, or what has happened.
      $$("li", steps).forEach(function (li, i) {
        var now = i === done && !!WORKING[s];
        li.classList.toggle("is-done", i < done);
        li.classList.toggle("is-now", now);
        li.lastChild.textContent = li.getAttribute(now ? "data-now" : "data-done");
      });
      say(msg, message(o));
      buttons(s === "expired" || s === "missing" ? ["again"] : s === "failed" || s === "disputed" ? ["help"] : []);
      show(readyBox, s === "ready");
      show(after, s === "ready");
      if (s === "ready") {
        $("#password").textContent = o.password;
        $("#validity").textContent = "Issued " + date(o.issuedAt) + " · Valid until " + date(o.validUntil);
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

    if (!ORDER_ID.test(id)) draw({ status: "missing" });
    else start();
  }
})();
