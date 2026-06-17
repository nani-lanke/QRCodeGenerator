/* =============================================================
   QR Profile Generator — app logic (vanilla JS)

   Privacy model:
   - All processing happens in this script, in the browser.
   - No fetch / XHR / WebSocket. No localStorage / sessionStorage / cookies.
   - The details are encoded as plain text directly inside the QR code, so
     scanning simply shows the information — nothing is sent to any server.
   ============================================================= */
(function () {
  "use strict";

  /* ----------------------------------------------------------
     Section / field definitions — single source of truth used
     for building the encoded payload, the preview, and the viewer.
     ---------------------------------------------------------- */
  var SECTIONS = [
    {
      key: "personal",
      label: "Personal Information",
      fields: [
        { id: "fullName", label: "Full Name" },
        { id: "nickname", label: "Nickname" }
      ]
    },
    {
      key: "contact",
      label: "Contact Information",
      fields: [
        { id: "mobile", label: "Mobile", type: "tel" },
        { id: "email", label: "Email", type: "email" }
      ]
    },
    {
      key: "social",
      label: "Social Media",
      fields: [
        { id: "instagram", label: "Instagram", type: "social", baseUrl: "https://instagram.com/" },
        { id: "facebook", label: "Facebook", type: "social", baseUrl: "https://facebook.com/" }
      ]
    }
  ];

  /* ----------------------------------------------------------
     Small helpers
     ---------------------------------------------------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function isValidEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }

  /* Decode a URL-safe base64 payload back into the original object. Used to
     render a shared profile link (…#p=…) in the viewer. */
  function decodeData(str) {
    str = str.replace(/-/g, "+").replace(/_/g, "/");
    while (str.length % 4) str += "=";
    var bin = atob(str);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  /* =============================================================
     ROUTING — decide whether we are generating or viewing.
     ============================================================= */
  function getPayloadFromHash() {
    var h = window.location.hash || "";
    var m = h.match(/(?:^#|[#&])p=([^&]+)/);
    if (!m) return null;
    try { return decodeData(m[1]); } catch (e) { return false; } // false = present but broken
  }

  function boot() {
    var payload = getPayloadFromHash();
    if (payload === null) {
      initGenerator();
    } else {
      initViewer(payload);
    }
  }

  /* =============================================================
     GENERATOR
     ============================================================= */
  function initGenerator() {
    var form = $("#profile-form");
    var statusEl = $("#form-status");

    /* ---- validation helpers ---- */
    function setError(id, on) {
      var input = document.getElementById(id);
      var msg = document.querySelector('[data-error-for="' + id + '"]');
      if (input) input.setAttribute("aria-invalid", on ? "true" : "false");
      if (msg) msg.hidden = !on;
    }

    // Nothing is required. We still gently check the format of optional
    // fields that have a value, so a typo'd email is flagged.
    var FORMAT_CHECKS = {
      email: function (v) { return isValidEmail(v); }
    };

    function validate() {
      var firstBad = null;
      Object.keys(FORMAT_CHECKS).forEach(function (id) {
        var v = (document.getElementById(id).value || "").trim();
        var bad = !!v && !FORMAT_CHECKS[id](v);
        setError(id, bad);
        if (bad && !firstBad) firstBad = id;
      });
      return firstBad;
    }

    // live-clear errors as the user types
    form.addEventListener("input", function (e) {
      var t = e.target;
      if (t && t.id && FORMAT_CHECKS[t.id]) {
        if (t.getAttribute("aria-invalid") === "true") setError(t.id, false);
      }
    });

    /* ---- build the structured payload ---- */
    function collect() {
      var data = { v: 1 };
      SECTIONS.forEach(function (sec) {
        var obj = {};
        sec.fields.forEach(function (f) {
          var node = document.getElementById(f.id);
          if (!node) return;
          var v = (node.value || "").trim();
          if (v) obj[f.id] = v;
        });
        if (Object.keys(obj).length) data[sec.key] = obj;
      });
      // generation timestamp (ISO)
      data.t = new Date().toISOString();
      return data;
    }

    /* ---- submit ---- */
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      statusEl.hidden = true;

      var bad = validate();
      if (bad) {
        statusEl.hidden = false;
        statusEl.textContent = "Please fix the highlighted field before generating.";
        var node = document.getElementById(bad);
        if (node) node.focus();
        return;
      }

      var data = collect();
      // Need at least one piece of information to make a meaningful QR.
      var hasInfo = SECTIONS.some(function (s) { return data[s.key]; });
      if (!hasInfo) {
        statusEl.hidden = false;
        statusEl.textContent = "Please fill in at least one field before generating a QR code.";
        return;
      }

      var text = buildProfileText(data);

      generateQR(text, data, function (ok) {
        if (!ok) {
          statusEl.hidden = false;
          statusEl.textContent = "That is a lot of information — too much to fit in a single QR code. Please shorten some fields and try again.";
          return;
        }
        renderResult(text, data);
        // Privacy: wipe everything from the form / memory after the QR exists.
        form.reset();
        Object.keys(FORMAT_CHECKS).forEach(function (id) { setError(id, false); });
        $("#qr-result").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    /* ---- clear button ---- */
    $("#clear-btn").addEventListener("click", function () {
      form.reset();
      statusEl.hidden = true;
      Object.keys(FORMAT_CHECKS).forEach(function (id) { setError(id, false); });
    });

    /* ---- preview toggle ---- */
    var previewToggle = $("#preview-toggle");
    previewToggle.addEventListener("click", function () {
      var pv = $("#qr-preview");
      var open = pv.hasAttribute("hidden");
      if (open) { pv.removeAttribute("hidden"); } else { pv.setAttribute("hidden", ""); }
      previewToggle.setAttribute("aria-expanded", String(open));
      previewToggle.textContent = open ? "Hide encoded preview" : "Show encoded preview";
    });
  }

  /* Build a plain, human-readable block of all entered information. This is
     what gets encoded into the QR code, so scanning simply *shows* the
     details as text — it does NOT open the Contacts app. Everything is built
     locally; nothing leaves the device. */
  function buildProfileText(data) {
    var lines = [];

    // Labels shown in the QR text — each field on its own line as
    // "Label : value".
    var QR_LABELS = {
      fullName: "Name",
      nickname: "Nick name",
      mobile: "Mobile",
      email: "Email",
      instagram: "Instagram",
      facebook: "Facebook"
    };

    SECTIONS.forEach(function (sec) {
      var obj = data[sec.key];
      if (!obj) return;
      sec.fields.forEach(function (f) {
        var v = obj[f.id];
        if (!v) return;
        var label = QR_LABELS[f.id] || f.label;
        lines.push(label + " : " + collapse(v));
      });
    });

    // Join with a comma + newline. Scanners that keep line breaks show one
    // field per line; scanners that collapse line breaks still show each
    // field separated by a comma.
    return lines.join(",\n");
  }

  /* Flatten multi-line values onto one line so each field stays readable
     as "Label: value" when shown by a scanner. */
  function collapse(v) {
    return String(v).replace(/\s*\r?\n\s*/g, ", ").trim();
  }

  /* Render the QR onto the canvas. Calls cb(true/false). */
  function generateQR(text, data, cb) {
    var canvas = $("#qr-canvas");
    if (typeof QRCode === "undefined" || !QRCode.toCanvas) {
      cb(false);
      return;
    }
    QRCode.toCanvas(canvas, text, {
      errorCorrectionLevel: "L", // lower EC => more data capacity
      margin: 2,
      scale: 8,
      color: { dark: "#1F2937", light: "#FFFFFF" }
    }, function (err) {
      if (err) { cb(false); return; }
      // keep the displayed size crisp & consistent
      canvas.style.width = "260px";
      canvas.style.height = "260px";
      cb(true);
    });
  }

  /* Render timestamp, download link, and the encoded-info preview. */
  function renderResult(text, data) {
    var result = $("#qr-result");
    result.hidden = false;

    var when = data.t ? new Date(data.t) : new Date();
    $("#qr-timestamp").textContent = "Generated " + when.toLocaleString();

    // download link from canvas
    try {
      $("#download-qr").href = $("#qr-canvas").toDataURL("image/png");
    } catch (e) { /* ignore */ }

    // preview
    var body = $("#qr-preview-body");
    body.innerHTML = "";
    SECTIONS.forEach(function (sec) {
      var obj = data[sec.key];
      if (!obj) return;
      var rows = [];
      sec.fields.forEach(function (f) {
        if (obj[f.id]) rows.push([f.label, obj[f.id]]);
      });
      if (!rows.length) return;
      body.appendChild(previewGroup(sec.label, rows));
    });

    // ensure preview is visible
    var pv = $("#qr-preview");
    pv.removeAttribute("hidden");
    var pt = $("#preview-toggle");
    pt.setAttribute("aria-expanded", "true");
    pt.textContent = "Hide encoded preview";
  }

  function previewGroup(name, rows) {
    var g = el("div", "preview-group");
    g.appendChild(el("p", "preview-group__name", name));
    rows.forEach(function (r) {
      var row = el("div", "preview-row");
      row.appendChild(el("span", "preview-row__label", r[0]));
      row.appendChild(el("span", "preview-row__value", r[1]));
      g.appendChild(row);
    });
    return g;
  }

  /* =============================================================
     VIEWER (what a person sees after scanning)
     ============================================================= */
  function initViewer(payload) {
    document.title = "Shared Profile · QR Profile Generator";
    $("#generator-view").hidden = true;
    var view = $("#viewer-view");
    view.hidden = false;

    var cardsRoot = $("#viewer-cards");

    if (!payload || typeof payload !== "object") {
      $("#viewer-error").hidden = false;
      return;
    }

    // header
    var name = (payload.personal && payload.personal.fullName) || "Shared Profile";
    $("#viewer-name").textContent = name;
    var subBits = [];
    if (payload.personal && payload.personal.nickname) subBits.push(payload.personal.nickname);
    $("#viewer-sub").textContent = subBits.join(" · ");

    var built = 0;
    SECTIONS.forEach(function (sec) {
      var obj = payload[sec.key];
      if (!obj) return;
      var rows = [];
      sec.fields.forEach(function (f) {
        var v = obj[f.id];
        if (!v) return;
        if (sec.key === "personal" && f.id === "fullName") return; // already in header
        rows.push(buildRow(f, v));
      });
      if (rows.length) { cardsRoot.appendChild(buildCard(sec.label, rows)); built++; }
    });

    // generated time footnote
    if (payload.t) {
      var when = new Date(payload.t);
      if (!isNaN(when.getTime())) {
        var note = el("p", "viewer-foot__note", "Profile created " + when.toLocaleString());
        cardsRoot.appendChild(note);
      }
    }

    if (!built) $("#viewer-error").hidden = false;
  }

  function buildCard(title, rows) {
    var card = el("section", "vcard");
    var h = el("h2", "vcard__title");
    h.appendChild(el("span", "dot"));
    h.appendChild(document.createTextNode(title));
    card.appendChild(h);
    rows.forEach(function (r) { card.appendChild(r); });
    return card;
  }

  /* Build one row, making phones/emails/links clickable & safe. */
  function buildRow(field, value) {
    var row = el("div", "vrow");
    row.appendChild(el("span", "vrow__label", field.label));
    var val = el("span", "vrow__value");

    var type = field.type;
    if (type === "tel") {
      val.appendChild(makeLink("tel:" + value.replace(/[^\d+]/g, ""), value));
    } else if (type === "email") {
      val.appendChild(makeLink("mailto:" + value, value));
    } else if (type === "social") {
      // Accept a full link, or a handle like "@name" / "name".
      var href = /^https?:\/\//i.test(value)
        ? value
        : (field.baseUrl || "https://") + value.replace(/^@/, "");
      val.appendChild(makeLink(href, value, true));
    } else {
      val.textContent = value;
    }
    row.appendChild(val);
    return row;
  }

  function makeLink(href, text, external) {
    var a = el("a", null, text);
    a.href = href;
    if (external) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
    return a;
  }

  /* boot */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
