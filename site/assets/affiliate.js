/* sideinstaller.net: an affiliate's own page (affiliate.html).

   Its address ends in #key=…, the affiliate's page key, which only they have.
   It travels after the #, so browsers don't send it to the site's server; the
   page asks the store's API for GET /affiliate/<key> and shows the answer:
   their sales (dates and amounts, nothing about who bought), what they've
   earned and been paid, and their link to share. */
(function () {
  "use strict";

  var doc = document;
  function $(sel) { return doc.querySelector(sel); }

  var page = $("#affiliate"), meta = $('meta[name="store-api"]');
  if (!page || !meta || !window.fetch) return;
  var API = (meta.getAttribute("content") || "").replace(/\/+$/, "");
  var SITE = location.origin;
  var KEY = /^[a-z2-7]{26}$/;

  var state = $("#affState"), body = $("#affBody");

  function euros(cents) {
    return (cents < 0 ? "-" : "") + "€" + (Math.abs(cents) / 100).toFixed(2);
  }
  function day(ms) {
    try { return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
    catch (e) { return new Date(ms).toDateString(); }
  }
  function say(text) {
    state.textContent = text;
    state.hidden = false;
    body.hidden = true;
  }
  function row(list, left, right, note) {
    var li = doc.createElement("li"), a = doc.createElement("span"), b = doc.createElement("span");
    a.textContent = left;
    b.textContent = right;
    if (note) b.className = "note";
    li.appendChild(a);
    li.appendChild(b);
    list.appendChild(li);
  }
  function copyText(text, btn) {
    var label = btn.querySelector("span"), was = label.textContent;
    function done() {
      label.textContent = "Copied";
      btn.classList.add("is-done");
      clearTimeout(btn.copyTimer);
      btn.copyTimer = setTimeout(function () { label.textContent = was; btn.classList.remove("is-done"); }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
  }

  function keyFromAddress() {
    var m = /(?:^|&)key=([^&]*)/.exec(location.hash.slice(1));
    var key = m ? m[1].toLowerCase() : "";
    return KEY.test(key) ? key : null;
  }

  function show(a) {
    var link = SITE + "/certificate.html?ref=" + a.code;
    $("#affTitle").textContent = "Hi, " + a.name;
    $("#statOwed").textContent = euros(Math.max(0, a.owed));
    $("#statSold").textContent = String(a.sold);
    $("#statEarned").textContent = euros(a.earned);
    $("#statPaid").textContent = euros(a.paid);
    var waiting = $("#affWaiting");
    waiting.hidden = !a.waiting;
    waiting.textContent = a.waiting === 1
      ? "1 more sale is paid and counts as soon as its certificate is issued."
      : a.waiting + " more sales are paid and count as soon as their certificates are issued.";

    $("#affLink").textContent = link;
    $("#copyLink").onclick = function () { copyText(link, this); };
    $("#affRule").textContent = "Every certificate bought through it earns you " + euros(a.cut) +
      " once it's issued, and buyers pay the usual price. A refund or a dispute takes a sale back off.";
    $("#affPaused").hidden = a.active;

    var sales = $("#salesList");
    sales.textContent = "";
    a.sales.forEach(function (s) {
      if (s.state === "counted") row(sales, day(s.at), euros(s.cents));
      else if (s.state === "waiting") row(sales, day(s.at), "Counts once issued", true);
      else row(sales, day(s.at), "Refunded, doesn't count", true);
    });
    $("#noSales").hidden = a.sales.length > 0;
    var listed = a.sales.length, total = a.sold + a.waiting;
    var more = $("#moreSales");
    more.hidden = total <= listed;
    more.textContent = "The latest " + listed + " are listed; the totals above count all of them.";

    var payouts = $("#payoutsList");
    payouts.textContent = "";
    a.payouts.forEach(function (p) { row(payouts, day(p.at), euros(p.cents)); });
    $("#noPayouts").hidden = a.payouts.length > 0;

    state.hidden = true;
    body.hidden = false;
  }

  function load() {
    var key = keyFromAddress();
    if (!key) {
      say("This page needs the full address you were sent, ending in #key=. Ask on the Discord if you've lost it.");
      return;
    }
    fetch(API + "/affiliate/" + key, { cache: "no-store" }).then(function (res) {
      if (res.status === 404) {
        say("This address doesn't open an affiliate page any more. It may have been replaced: ask on the Discord for the new one.");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      return res.json().then(show);
    }).catch(function () {
      say("Your sales couldn't be loaded. Try again in a minute.");
    });
  }

  window.addEventListener("hashchange", load);
  load();
})();
