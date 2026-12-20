/*!
 * LEDFactory-Suche 1.0 – eigene Shop-Suche für www.ledfactory.at
 * Ersetzt die Lightspeed-Livesuche: Tippfehler, ß/ss, Umlaute, Synonyme,
 * Weiterleitungen, Kategorien, Ergebnisseite mit Filter.
 * Keine Cookies, kein Tracking durch Dritte. Fällt der Index aus, bleibt die
 * normale Lightspeed-Suche unverändert in Betrieb.
 *
 * Einbau: <script src="…/ledsuche.js" data-index="…/suchindex.json" defer></script>
 */
(function () {
  "use strict";

  var SCRIPT = document.currentScript;
  var INDEX_URL = (SCRIPT && SCRIPT.getAttribute("data-index")) || "suchindex.json";
  var NUR_API = SCRIPT && SCRIPT.hasAttribute("data-nur-api"); // für Tests: keine Oberfläche
  var PRO_SEITE = 24;

  /* ------------------------------------------------------------------ */
  /* Text normalisieren                                                   */
  /* ------------------------------------------------------------------ */
  function norm(s) {
    s = String(s || "").toLowerCase();
    s = s.replace(/ß/g, "ss").replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue");
    s = s.normalize ? s.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : s;
    s = s.replace(/(\d),(\d)/g, "$1.$2");
    s = s.replace(/[^a-z0-9.]+/g, " ").replace(/\.(?!\d)|(^|\s)\./g, " ");
    // "gu 10" -> "gu10", "e 27" -> "e27", "t 8" -> "t8"
    s = s.replace(/(^|\s)([a-z]{1,2}) (\d+)(?=\s|$)/g, "$1$2$3");
    return s.replace(/\s+/g, " ").trim();
  }
  function tokens(s) {
    s = norm(s);
    return s ? s.split(" ") : [];
  }

  /* Damerau-Levenshtein mit Abbruch, sobald > max */
  function abstand(a, b, max) {
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    var d = [], i, j;
    for (i = 0; i <= la; i++) { d[i] = [i]; }
    for (j = 1; j <= lb; j++) { d[0][j] = j; }
    for (i = 1; i <= la; i++) {
      var zeilenMin = max + 1;
      for (j = 1; j <= lb; j++) {
        var k = a[i - 1] === b[j - 1] ? 0 : 1;
        var v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + k);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
        d[i][j] = v;
        if (v < zeilenMin) zeilenMin = v;
      }
      if (zeilenMin > max) return max + 1;
    }
    return d[la][lb];
  }

  /* ------------------------------------------------------------------ */
  /* Such-Maschine                                                        */
  /* ------------------------------------------------------------------ */
  function Maschine(index) {
    var e = index.einstellungen || {};
    this.e = e;
    this.produkte = index.produkte;
    this.kategorien = index.kategorien;
    this.erstellt = index.erstellt;
    var self = this;

    this.stopp = {};
    (e.stoppwoerter || []).forEach(function (w) { self.stopp[norm(w)] = 1; });

    // Kategorien nach id
    this.katNachId = {};
    this.katNachUrl = {};
    this.kategorien.forEach(function (k, i) {
      k._i = i;
      self.katNachId[k.id] = k;
      self.katNachUrl[k.u.replace(/\/+$/, "")] = k;
      k._tok = tokens(k.t);
    });

    // Invertierter Index: wort -> {produktIndex: gewicht}
    var inv = {};
    var feld = {};
    function add(wort, pi, g) {
      if (!feld[wort] || feld[wort] < g) feld[wort] = g;
    }
    function feldEnde(pi) {
      for (var w in feld) {
        var m = inv[w] || (inv[w] = {});
        m[pi] = (m[pi] || 0) + feld[w];
      }
      feld = {};
    }
    var zubehoer = {};
    (e.zubehoer_woerter || []).forEach(function (w) { zubehoer[norm(w)] = 1; });
    this.zubehoer = zubehoer;
    this.produkte.forEach(function (p, pi) {
      var t = tokens(p.t);
      p._nt = " " + t.join(" ") + " ";
      var fuer = false;
      t.forEach(function (w, j) {
        if (w === "fuer" || w === "for" || w === "fur" || w === "zu" || w === "passend") fuer = true;
        var g = fuer ? 1.2 : (j < 4 ? 3.4 : 3);
        add(w, pi, g);
        if (j > 0) add(t[j - 1] + w, pi, g * 0.95); // "led streifen" -> "ledstreifen"
        if (zubehoer[w]) p._zub = 1;
      });
      feldEnde(pi);
      (p.k || []).forEach(function (kid) {
        var k = self.katNachId[kid];
        if (!k) return;
        k._tok.forEach(function (w) { add(w, pi, 1.6); });
      });
      feldEnde(pi);
      tokens(p.d).forEach(function (w) { add(w, pi, 0.8); });
      feldEnde(pi);
      [p.c, p.e, p.s].forEach(function (c) { if (c) add(norm(c).replace(/ /g, ""), pi, 3); });
      feldEnde(pi);
    });
    this.inv = inv;
    this.woerter = Object.keys(inv);

    // Synonyme: normalisierte Phrase -> Gruppe (Liste von Token-Listen)
    this.syn = {};
    (e.synonyme || []).forEach(function (gruppe) {
      var alt = gruppe.map(function (x) { return tokens(x); }).filter(function (x) { return x.length; });
      alt.forEach(function (a) { self.syn[a.join(" ")] = alt; });
    });
    this.synMaxLaenge = 1;
    Object.keys(this.syn).forEach(function (k) { self.synMaxLaenge = Math.max(self.synMaxLaenge, k.split(" ").length); });

    this.weiter = {};
    (e.weiterleitungen || []).forEach(function (r) {
      (r.suchen || []).forEach(function (s) { self.weiter[norm(s)] = r.ziel; });
    });
    this.vorne = {};
    (e.kategorie_vorne || []).forEach(function (r) {
      var k = self.katNachUrl[String(r.kategorie || "").replace(/\/+$/, "")];
      if (!k) return;
      (r.suchen || []).forEach(function (s) { self.vorne[norm(s)] = k.id; });
    });
    this._cacheWort = {};
  }

  /* Welche Index-Wörter passen zu einem Suchwort? -> {wort: faktor} */
  Maschine.prototype.passendeWoerter = function (q, istLetztes) {
    var key = q + (istLetztes ? "|L" : "");
    if (this._cacheWort[key]) return this._cacheWort[key];
    var r = {}, inv = this.inv, ws = this.woerter, i, w;
    if (inv[q]) r[q] = 1;
    var zahl = /^\d/.test(q);
    if (q.length >= 3 || (istLetztes && q.length >= 2)) {
      for (i = 0; i < ws.length; i++) {
        w = ws[i];
        if (w === q || w.length <= q.length) continue;
        if (w.lastIndexOf(q, 0) === 0 && !zahl && q.length >= 4 && /^(n|en|e|s|er|es)$/.test(w.slice(q.length))) {
          r[w] = Math.max(r[w] || 0, 0.95); // Einzahl/Mehrzahl: "aussenleuchte" -> "aussenleuchten"
        } else if (w.lastIndexOf(q, 0) === 0) {
          // Präfix: "decken" -> "deckenleuchte"; Zahlen nur bei Einheit dahinter ("24" -> "24v")
          if (zahl && /\d/.test(w.charAt(q.length))) continue;
          r[w] = Math.max(r[w] || 0, istLetztes ? 0.85 : 0.7);
        } else if (q.length >= 4 && !zahl && w.indexOf(q) > 0) {
          // Wortteil: "leuchte" -> "deckenleuchte", "streifen" -> "ledstreifen"
          r[w] = Math.max(r[w] || 0, w.length - q.length <= 8 ? 0.6 : 0.45);
        }
      }
    }
    // Tippfehler nur, wenn das Wort selbst nicht vorkommt
    if (!inv[q] && q.length >= 4 && !zahl) {
      var max = q.length >= 8 ? 2 : 1;
      for (i = 0; i < ws.length; i++) {
        w = ws[i];
        if (r[w] || Math.abs(w.length - q.length) > max || w.charAt(0) !== q.charAt(0) && q.length < 6) continue;
        var d = abstand(q, w, max);
        if (d <= max) r[w] = Math.max(r[w] || 0, d === 1 ? 0.75 : 0.55);
        // Tippfehler im Wortanfang eines langen Wortes ("strefen" in "streifenset")
        else if (istLetztes && w.length > q.length + 1 && abstand(q, w.slice(0, q.length + 1), 1) <= 1) r[w] = Math.max(r[w] || 0, 0.5);
      }
    }
    this._cacheWort[key] = r;
    return r;
  };

  /* Treffer für eine Wortfolge (alle Wörter müssen vorkommen) -> {pi: score} */
  Maschine.prototype.trefferFolge = function (folge, letzteFolge) {
    var self = this, ergebnis = null;
    for (var j = 0; j < folge.length; j++) {
      var q = folge[j];
      var woerter = self.passendeWoerter(q, letzteFolge && j === folge.length - 1);
      var m = {};
      Object.keys(woerter).forEach(function (w) {
        var f = woerter[w], post = self.inv[w];
        for (var pi in post) {
          var s = post[pi] * f;
          if (!m[pi] || m[pi] < s) m[pi] = s;
        }
      });
      if (ergebnis === null) ergebnis = m;
      else {
        var neu = {};
        for (var pi2 in ergebnis) if (m[pi2]) neu[pi2] = ergebnis[pi2] + m[pi2];
        ergebnis = neu;
      }
    }
    if (ergebnis && folge.length > 1) for (var k in ergebnis) ergebnis[k] /= folge.length;
    return ergebnis || {};
  };

  /* Zusammengesetztes Wort in zwei bekannte Wörter teilen (nur wenn es selbst selten ist) */
  Maschine.prototype.teilen = function (q, immer) {
    if (q.length < 8 || /\d/.test(q)) return null;
    var post = this.inv[q];
    if (!immer && post && Object.keys(post).length >= 5) return null;
    var best = null;
    for (var i = 3; i <= q.length - 3; i++) {
      var a = q.slice(0, i), b = q.slice(i);
      if (b === "s" || a === "s") continue;
      var a2 = this.inv[a] ? a : (a.slice(-1) === "s" || a.slice(-1) === "n") && this.inv[a.slice(0, -1)] ? a.slice(0, -1) : null; // Fugen-s/-n
      if (!a2 || !this.inv[b]) continue;
      var n = Math.min(Object.keys(this.inv[a2]).length, Object.keys(this.inv[b]).length);
      if (!best || n > best.n) best = { w: [a2, b], n: n };
    }
    return best ? best.w : null;
  };

  /* Suchanfrage in "Stellen" zerlegen; jede Stelle hat Alternativen (Synonyme) */
  Maschine.prototype.zerlegen = function (q) {
    var t = tokens(q), stellen = [], i = 0, self = this;
    while (i < t.length) {
      var gefunden = null;
      for (var n = Math.min(this.synMaxLaenge, t.length - i); n >= 1; n--) {
        var phrase = t.slice(i, i + n).join(" ");
        if (this.syn[phrase]) { gefunden = { n: n, phrase: phrase }; break; }
      }
      if (gefunden) {
        var alt = this.syn[gefunden.phrase].map(function (a) {
          return { w: a, g: a.join(" ") === gefunden.phrase ? 1 : 0.75 };
        });
        // Synonyme aus einem Wort zusätzlich zerlegt suchen: "solarleuchte" -> "solar" + "leuchte"
        alt.slice().forEach(function (a) {
          if (a.w.length !== 1) return;
          var tl = self.teilen(a.w[0], true);
          if (tl) alt.push({ w: tl, g: a.g * 0.7 });
        });
        stellen.push({ alt: alt, text: gefunden.phrase });
        i += gefunden.n;
      } else {
        var alt1 = [{ w: [t[i]], g: 1 }];
        var teile = this.teilen(t[i]);
        if (teile) alt1.push({ w: teile, g: 0.8 });
        stellen.push({ alt: alt1, text: t[i], stopp: !!self.stopp[t[i]] });
        i++;
      }
    }
    // Stoppwörter weglassen, außer die Suche besteht nur daraus
    var ohne = stellen.filter(function (s) { return !s.stopp; });
    return ohne.length ? ohne : stellen;
  };

  /* Hauptfunktion */
  Maschine.prototype.suchen = function (q, opt) {
    opt = opt || {};
    var qn = norm(q);
    var res = { q: q, qn: qn, produkte: [], kategorien: [], weiterleitung: null, oder: false };
    if (!qn) return res;
    if (this.weiter[qn]) res.weiterleitung = this.weiter[qn];

    var self = this;
    var stellen = this.zerlegen(q);
    var live = !!opt.live;
    var proStelle = stellen.map(function (st, si) {
      var m = {};
      var istLetzte = live && si === stellen.length - 1;
      st.alt.forEach(function (a) {
        var r = self.trefferFolge(a.w, istLetzte);
        for (var pi in r) {
          var s = r[pi] * a.g;
          if (!m[pi] || m[pi] < s) m[pi] = s;
        }
      });
      return m;
    });

    // UND über alle Stellen; wenn nichts: ODER (meiste Stellen zuerst)
    function kombinieren(und) {
      var summe = {}, anzahl = {};
      proStelle.forEach(function (m) {
        for (var pi in m) { summe[pi] = (summe[pi] || 0) + m[pi]; anzahl[pi] = (anzahl[pi] || 0) + 1; }
      });
      var out = [];
      for (var pi in summe) {
        if (und && anzahl[pi] < proStelle.length) continue;
        out.push({ i: +pi, s: summe[pi] + (und ? 0 : anzahl[pi] * 10) });
      }
      return out;
    }
    var liste = kombinieren(true);
    if (!liste.length && proStelle.length > 1) { liste = kombinieren(false); res.oder = true; }

    // Artikelnummer / EAN genau
    var qc = qn.replace(/ /g, "");
    var vorneKat = this.vorne[qn];
    if (vorneKat) {
      var drin = {};
      liste.forEach(function (x) { drin[x.i] = 1; });
      this.produkte.forEach(function (p, pi) {
        if (!drin[pi] && p.k && p.k.indexOf(vorneKat) >= 0) liste.push({ i: pi, s: 1 });
      });
    }
    var qZub = tokens(q).some(function (w) { return self.zubehoer[w]; });
    liste.forEach(function (x) {
      var p = self.produkte[x.i];
      if (qc && (norm(p.c).replace(/ /g, "") === qc || p.e === qc || norm(p.s).replace(/ /g, "") === qc)) x.s += 1000;
      // ganze Phrase im Titel
      if (qn.length > 2) {
        var pos = p._nt.indexOf(" " + qn);
        if (pos === 0) x.s *= 1.35; else if (pos > 0) x.s *= 1.2;
      }
      if (vorneKat && p.k && p.k.indexOf(vorneKat) >= 0) x.s *= 3;
      if (!p.a) x.s *= 0.75;
      if (p._zub && !qZub) x.s *= 0.6;
    });
    liste.sort(function (a, b) { return b.s - a.s || self.produkte[a.i].t.length - self.produkte[b.i].t.length; });
    res.produkte = liste.map(function (x) { return self.produkte[x.i]; });
    res.scores = liste;

    // Kategorien: Titel passt, oder viele Treffer liegen darin
    var katScore = {};
    var top = liste.slice(0, 60);
    top.forEach(function (x, rang) {
      (self.produkte[x.i].k || []).forEach(function (kid) { katScore[kid] = (katScore[kid] || 0) + 1 / (1 + rang / 10); });
    });
    this.kategorien.forEach(function (k) {
      var nt = " " + k._tok.join(" ") + " ";
      var treffer = stellen.every(function (st) {
        return st.alt.some(function (a) {
          return a.w.every(function (w) { return nt.indexOf(" " + w) >= 0 || nt.indexOf(w) > 0 && w.length >= 4; });
        });
      });
      if (treffer) katScore[k.id] = (katScore[k.id] || 0) + 20;
    });
    res.kategorien = Object.keys(katScore)
      .map(function (id) { return { k: self.katNachId[id], s: katScore[id] }; })
      .filter(function (x) { return x.k && x.k.n > 0 && x.s >= 1.5; })
      .sort(function (a, b) { return b.s - a.s; })
      .map(function (x) { return x.k; });
    return res;
  };

  /* ------------------------------------------------------------------ */
  /* Index laden                                                          */
  /* ------------------------------------------------------------------ */
  var maschine = null, ladeVersprechen = null, AUS = false;
  var T = {
    kategorien: "Kategorien", produkte: "Produkte", alle_ergebnisse: "Alle Ergebnisse anzeigen",
    keine_treffer: "Leider nichts gefunden.", keine_treffer_hilfe: "", nur_lieferbar: "nur lieferbare",
    mehr: "Mehr anzeigen", kontakt_link: ""
  };
  function texteSetzen(m) {
    var e = m.e || {}, tx = e.texte || {};
    Object.keys(T).forEach(function (k) { if (tx[k]) T[k] = tx[k]; });
    if (e.kontakt_link) T.kontakt_link = e.kontakt_link;
  }
  function laden() {
    if (ladeVersprechen) return ladeVersprechen;
    ladeVersprechen = fetch(INDEX_URL, { credentials: "omit" })
      .then(function (r) { if (!r.ok) throw new Error("Index " + r.status); return r.json(); })
      .then(function (idx) { maschine = new Maschine(idx); texteSetzen(maschine); return maschine; });
    ladeVersprechen.catch(function (err) {
      AUS = true;
      if (document.body) document.body.classList.remove("lsx-aktiv");
      if (drop) drop.style.display = "none";
      if (window.console) console.warn("LEDFactory-Suche nicht aktiv, Lightspeed-Suche übernimmt:", err);
    });
    return ladeVersprechen;
  }

  window.LEDSuche = {
    laden: laden,
    suchen: function (q, opt) { return laden().then(function (m) { return m.suchen(q, opt); }); },
    norm: norm,
    _Maschine: Maschine
  };
  if (NUR_API) return;

  /* ------------------------------------------------------------------ */
  /* Oberfläche                                                           */
  /* ------------------------------------------------------------------ */
  var CSS = [
    ".lsx-drop{position:fixed;z-index:2147483000;background:#fff;border:1px solid #ddd;border-radius:6px;box-shadow:0 10px 30px rgba(0,0,0,.18);font:14px/1.35 inherit;color:#222;max-height:75vh;overflow:auto;width:560px;max-width:96vw}",
    ".lsx-drop *{box-sizing:border-box}",
    ".lsx-h{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#888;padding:10px 14px 4px}",
    ".lsx-cats{display:flex;flex-wrap:wrap;gap:6px;padding:4px 14px 8px}",
    ".lsx-chip{display:inline-block;border:1px solid #cfe3e3;background:#f2f8f8;color:#2f6f6e;border-radius:14px;padding:4px 10px;font-size:13px;text-decoration:none;cursor:pointer}",
    ".lsx-chip:hover,.lsx-chip.on{background:#4c9c9b;color:#fff;border-color:#4c9c9b}",
    ".lsx-item{display:flex;gap:12px;align-items:center;padding:7px 14px;text-decoration:none;color:#222}",
    ".lsx-item:hover,.lsx-item.sel{background:#f3f6f6}",
    ".lsx-item img{width:48px;height:48px;object-fit:contain;flex:none;background:#fff}",
    ".lsx-t{flex:1;min-width:0}",
    ".lsx-t b{font-weight:600;color:#000}",
    ".lsx-p{white-space:nowrap;font-weight:600}",
    ".lsx-old{color:#999;text-decoration:line-through;font-weight:400;margin-right:6px}",
    ".lsx-na{color:#b25;font-size:12px}",
    ".lsx-more{display:block;margin:8px 14px 12px;text-align:center;background:#4c9c9b;color:#fff!important;border-radius:4px;padding:9px;text-decoration:none;font-weight:600;cursor:pointer}",
    ".lsx-leer{padding:14px}",
    ".lsx-leer a{color:#4c9c9b}",
    ".lsx-layer{position:fixed;inset:0;z-index:2147483001;background:#fff;overflow:auto;color:#222}",
    ".lsx-layer *{box-sizing:border-box}",
    ".lsx-top{position:sticky;top:0;background:#fff;border-bottom:1px solid #e5e5e5;padding:12px 16px;display:flex;gap:10px;align-items:center;z-index:2}",
    ".lsx-top input{flex:1;font-size:17px;padding:10px 12px;border:1px solid #ccc;border-radius:4px;min-width:0}",
    ".lsx-x{font-size:28px;line-height:1;background:none;border:0;cursor:pointer;color:#555;padding:0 6px}",
    ".lsx-wrap{max-width:1200px;margin:0 auto;padding:16px}",
    ".lsx-bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin:6px 0 14px}",
    ".lsx-bar select{padding:6px;border:1px solid #ccc;border-radius:4px}",
    ".lsx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:14px}",
    ".lsx-card{border:1px solid #eee;border-radius:6px;padding:10px;text-decoration:none;color:#222;display:flex;flex-direction:column;gap:6px}",
    ".lsx-card:hover{border-color:#4c9c9b;box-shadow:0 4px 14px rgba(0,0,0,.08)}",
    ".lsx-card img{width:100%;aspect-ratio:1/1;object-fit:contain}",
    ".lsx-card .lsx-t{font-size:14px}",
    ".lsx-btn{display:block;margin:20px auto;background:#4c9c9b;color:#fff;border:0;border-radius:4px;padding:10px 22px;font-size:15px;cursor:pointer}",
    "@media (max-width:600px){.lsx-grid{grid-template-columns:1fr 1fr;gap:8px}.lsx-card{padding:6px}.lsx-card .lsx-t{font-size:13px}.lsx-wrap{padding:10px}.lsx-fcats{flex-wrap:nowrap!important;overflow-x:auto;padding-bottom:4px!important}.lsx-fcats .lsx-chip{white-space:nowrap}.lsx-info h2{font-size:18px}.lsx-item img{width:40px;height:40px}}",
    "body.lsx-aktiv #searchResults{display:none!important}",
    "body.lsx-offen{overflow:hidden}"
  ].join("\n");

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function preis(p) {
    function f(x) { return "€ " + Number(x).toFixed(2).replace(".", ","); }
    var s = "";
    if (p.po && p.po > p.pr) s += '<span class="lsx-old">' + f(p.po) + "</span>";
    return s + (p.pr ? f(p.pr) : "");
  }
  function markieren(titel, qn) {
    var ws = qn.split(" ").filter(function (w) { return w.length > 1; });
    if (!ws.length) return esc(titel);
    // grob: Wörter des Titels fett, deren normalisierte Form mit einem Suchwort beginnt
    return titel.split(/(\s+)/).map(function (teil) {
      var n = norm(teil);
      var hit = n && ws.some(function (w) { return n.indexOf(w) === 0 || n.indexOf(w) > 0 && w.length >= 4; });
      return hit ? "<b>" + esc(teil) + "</b>" : esc(teil);
    }).join("");
  }
  function gtagEvent(name, daten) {
    try { if (typeof window.gtag === "function") window.gtag("event", name, daten); } catch (e) { /* nichts */ }
  }

  var drop = null, aktivesFeld = null, auswahl = -1, letzteRes = null;

  function dropdownZeigen(feld, res) {
    letzteRes = res;
    if (!drop) {
      drop = document.createElement("div");
      drop.className = "lsx-drop";
      drop.setAttribute("role", "listbox");
      document.body.appendChild(drop);
      drop.addEventListener("mousedown", function (e) { e.preventDefault(); });
    }
    var html = "";
    if (res.weiterleitung) {
      html += '<a class="lsx-more" href="' + esc(res.weiterleitung) + '">Zur passenden Seite →</a>';
    }
    if (res.kategorien.length) {
      html += '<div class="lsx-h">' + esc(T.kategorien) + '</div><div class="lsx-cats">' +
        res.kategorien.slice(0, 4).map(function (k) {
          return '<a class="lsx-chip" href="' + esc(k.u) + '">' + esc(k.t) + (k.p ? ' <small style="opacity:.7">(' + esc(k.p.split(" › ").pop()) + ")</small>" : "") + "</a>";
        }).join("") + "</div>";
    }
    if (res.produkte.length) {
      html += '<div class="lsx-h">' + esc(T.produkte) + "</div>";
      html += res.produkte.slice(0, 6).map(function (p, i) {
        return '<a class="lsx-item" data-i="' + i + '" href="' + esc(p.u) + '">' +
          (p.b ? '<img loading="lazy" alt="" src="' + esc(p.b.replace("200x200x2", "100x100x2")) + '">' : "") +
          '<span class="lsx-t">' + markieren(p.t, res.qn) + (p.a ? "" : ' <span class="lsx-na">nicht lieferbar</span>') + "</span>" +
          '<span class="lsx-p">' + preis(p) + "</span></a>";
      }).join("");
      html += '<a class="lsx-more" data-alle="1">' + esc(T.alle_ergebnisse) + " (" + res.produkte.length + ")</a>";
    } else if (!res.weiterleitung) {
      html += '<div class="lsx-leer">' + esc(T.keine_treffer) + "<br>" +
        (T.kontakt_link ? '<a href="' + esc(T.kontakt_link) + '">' + esc(T.keine_treffer_hilfe) + "</a>" : "") + "</div>";
    }
    drop.innerHTML = html;
    auswahl = -1;
    var alle = drop.querySelector("[data-alle]");
    if (alle) alle.addEventListener("click", function () { ergebnisseOeffnen(feld.value); });
    positionieren(feld);
    drop.style.display = "block";
  }
  function positionieren(feld) {
    if (!drop) return;
    var r = feld.getBoundingClientRect();
    var breite = Math.min(Math.max(r.width, 560), window.innerWidth - 8);
    var links = Math.min(Math.max(4, r.left), window.innerWidth - breite - 4);
    drop.style.top = (r.bottom + 4) + "px";
    drop.style.left = links + "px";
    drop.style.width = breite + "px";
  }
  function ladeHinweis(feld) {
    if (!drop) {
      drop = document.createElement("div");
      drop.className = "lsx-drop";
      drop.setAttribute("role", "listbox");
      document.body.appendChild(drop);
      drop.addEventListener("mousedown", function (e) { e.preventDefault(); });
    }
    drop.innerHTML = '<div class="lsx-leer" style="color:#888">Suche wird geladen …</div>';
    positionieren(feld);
    drop.style.display = "block";
  }
  function dropdownZu() { if (drop) drop.style.display = "none"; auswahl = -1; }

  var timer = null;
  function eingabe(feld) {
    aktivesFeld = feld;
    clearTimeout(timer);
    var q = feld.value;
    if (norm(q).length < 2) { dropdownZu(); return; }
    timer = setTimeout(function () {
      if (feld.value !== q || AUS) return;
      if (!maschine) {
        ladeHinweis(feld);
        laden().then(function () { if (feld.value === q) eingabe(feld); }, function () {});
        return;
      }
      dropdownZeigen(feld, maschine.suchen(q, { live: true }));
    }, 90);
  }

  function absendenSicher(feld) {
    var q = feld.value;
    if (maschine) { absenden(q); return; }
    laden().then(function () { absenden(q); }, function () {
      if (feld.form) HTMLFormElement.prototype.submit.call(feld.form);
    });
  }
  function absenden(q) {
    if (!maschine) return false;
    var res = maschine.suchen(q);
    gtagEvent("search", { search_term: q, ledsuche_treffer: res.produkte.length });
    if (res.weiterleitung) { window.location.href = res.weiterleitung; return true; }
    ergebnisseOeffnen(q);
    return true;
  }

  /* ---- Ergebnisseite (Ebene über dem Shop) ---- */
  var layer = null, zustand = null;
  function ergebnisseOeffnen(q, ohneVerlauf) {
    if (!maschine) return;
    dropdownZu();
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "lsx-layer";
      layer.setAttribute("role", "dialog");
      layer.setAttribute("aria-label", "Suchergebnisse");
      layer.innerHTML =
        '<div class="lsx-top"><input type="search" aria-label="Suche" autocomplete="off"><button class="lsx-x" aria-label="Schließen">×</button></div>' +
        '<div class="lsx-wrap"><div class="lsx-info"></div><div class="lsx-cats lsx-fcats" style="padding:0;margin:10px 0"></div>' +
        '<div class="lsx-bar"><label><input type="checkbox" class="lsx-lief"> ' + esc(T.nur_lieferbar) + '</label>' +
        '<select class="lsx-sort"><option value="r">Relevanz</option><option value="pa">Preis aufsteigend</option><option value="pd">Preis absteigend</option><option value="n">Name A–Z</option></select></div>' +
        '<div class="lsx-grid"></div><button class="lsx-btn lsx-mehr">' + esc(T.mehr) + "</button></div>";
      document.body.appendChild(layer);
      var inp = layer.querySelector(".lsx-top input");
      var t2 = null;
      inp.addEventListener("input", function () {
        clearTimeout(t2);
        t2 = setTimeout(function () { zustand.q = inp.value; zustand.kat = null; zustand.n = PRO_SEITE; layerZeichnen(); }, 200);
      });
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { var r = maschine.suchen(inp.value); if (r.weiterleitung) location.href = r.weiterleitung; }
        if (e.key === "Escape") ergebnisseSchliessen();
      });
      layer.querySelector(".lsx-x").addEventListener("click", function () { ergebnisseSchliessen(); });
      layer.querySelector(".lsx-sort").addEventListener("change", function (e) { zustand.sort = e.target.value; zustand.n = PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-lief").addEventListener("change", function (e) { zustand.lief = e.target.checked; zustand.n = PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-mehr").addEventListener("click", function () { zustand.n += PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-fcats").addEventListener("click", function (e) {
        var c = e.target.closest("[data-kat]");
        if (!c) return;
        e.preventDefault();
        var id = +c.getAttribute("data-kat");
        zustand.kat = zustand.kat === id ? null : id;
        zustand.n = PRO_SEITE;
        layerZeichnen();
      });
    }
    zustand = { q: q, kat: null, sort: "r", lief: false, n: PRO_SEITE };
    layer.querySelector(".lsx-top input").value = q;
    layer.querySelector(".lsx-sort").value = "r";
    layer.querySelector(".lsx-lief").checked = false;
    layer.style.display = "block";
    document.body.classList.add("lsx-offen");
    if (!ohneVerlauf) {
      try { history.pushState({ lsx: q }, "", "#suche=" + encodeURIComponent(q)); } catch (e) { /* nichts */ }
    }
    layerZeichnen();
    layer.scrollTop = 0;
  }
  function ergebnisseSchliessen(ausVerlauf) {
    if (!layer || layer.style.display === "none") return;
    layer.style.display = "none";
    document.body.classList.remove("lsx-offen");
    if (!ausVerlauf && /^#suche=/.test(location.hash)) history.back();
  }
  function layerZeichnen() {
    var res = maschine.suchen(zustand.q);
    var liste = res.produkte.slice();
    // Kategorie-Filter aus den Treffern
    var zaehl = {};
    liste.forEach(function (p) { (p.k || []).forEach(function (k) { zaehl[k] = (zaehl[k] || 0) + 1; }); });
    var filterKats = res.kategorien.filter(function (k) { return zaehl[k.id]; }).slice(0, 10);
    if (zustand.kat) liste = liste.filter(function (p) { return p.k && p.k.indexOf(zustand.kat) >= 0; });
    if (zustand.lief) liste = liste.filter(function (p) { return p.a; });
    if (zustand.sort === "pa") liste.sort(function (a, b) { return a.pr - b.pr; });
    if (zustand.sort === "pd") liste.sort(function (a, b) { return b.pr - a.pr; });
    if (zustand.sort === "n") liste.sort(function (a, b) { return a.t.localeCompare(b.t, "de"); });

    var info = layer.querySelector(".lsx-info");
    if (!norm(zustand.q)) info.innerHTML = "";
    else if (!liste.length) {
      info.innerHTML = "<h2 style=\"margin:4px 0\">" + esc(T.keine_treffer) + "</h2>" +
        (T.kontakt_link ? '<p><a style="color:#4c9c9b" href="' + esc(T.kontakt_link) + '">' + esc(T.keine_treffer_hilfe) + "</a></p>" : "");
    } else {
      info.innerHTML = "<h2 style=\"margin:4px 0\">" + liste.length + " Ergebnisse für „" + esc(zustand.q) + "“</h2>" +
        (res.oder ? '<p style="color:#888;margin:2px 0">Keine Produkte mit allen Suchwörtern – ähnliche Treffer:</p>' : "") +
        (res.weiterleitung ? '<p><a style="color:#4c9c9b" href="' + esc(res.weiterleitung) + '">Zur passenden Themenseite →</a></p>' : "");
    }
    layer.querySelector(".lsx-fcats").innerHTML = filterKats.map(function (k) {
      return '<a href="' + esc(k.u) + '" data-kat="' + k.id + '" class="lsx-chip' + (zustand.kat === k.id ? " on" : "") + '">' +
        esc(k.t) + " (" + zaehl[k.id] + ")</a>";
    }).join("");
    layer.querySelector(".lsx-grid").innerHTML = liste.slice(0, zustand.n).map(function (p) {
      return '<a class="lsx-card" href="' + esc(p.u) + '">' +
        (p.b ? '<img loading="lazy" alt="" src="' + esc(p.b) + '">' : "") +
        '<span class="lsx-t">' + markieren(p.t, res.qn) + "</span>" +
        '<span class="lsx-p">' + preis(p) + "</span>" +
        (p.a ? "" : '<span class="lsx-na">derzeit nicht lieferbar</span>') + "</a>";
    }).join("");
    layer.querySelector(".lsx-mehr").style.display = liste.length > zustand.n ? "block" : "none";
  }

  /* ---- Suchfelder des Themes übernehmen ---- */
  function istSuchfeld(el) {
    if (!el || el.tagName !== "INPUT" || el.name !== "q") return false;
    var f = el.form;
    return !!(f && /\/search\/?/.test(f.getAttribute("action") || ""));
  }

  function einhaengen() {
    var st = document.createElement("style");
    st.textContent = CSS;
    document.head.appendChild(st);
    document.body.classList.add("lsx-aktiv");

    // Capture-Phase auf window: kommt vor den Handlern des Themes
    ["input", "keyup", "keypress", "paste"].forEach(function (typ) {
      window.addEventListener(typ, function (e) {
        if (AUS || !istSuchfeld(e.target)) return;
        e.stopImmediatePropagation();
        if (typ === "input" || typ === "paste") eingabe(e.target);
      }, true);
    });
    window.addEventListener("keydown", function (e) {
      if (AUS || !istSuchfeld(e.target)) return;
      var items = drop && drop.style.display !== "none" ? drop.querySelectorAll(".lsx-item") : [];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!items.length) return;
        e.preventDefault();
        auswahl = (auswahl + (e.key === "ArrowDown" ? 1 : -1) + items.length + 1) % (items.length + 1);
        if (auswahl === items.length) auswahl = -1;
        for (var i = 0; i < items.length; i++) items[i].classList.toggle("sel", i === auswahl);
        e.stopImmediatePropagation();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (auswahl >= 0 && items[auswahl]) { location.href = items[auswahl].href; return; }
        absendenSicher(e.target);
      } else if (e.key === "Escape") {
        dropdownZu();
      }
    }, true);
    window.addEventListener("submit", function (e) {
      var f = e.target;
      var feld = f && f.querySelector && f.querySelector('input[name="q"]');
      if (AUS || !feld || !istSuchfeld(feld)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      absendenSicher(feld);
    }, true);
    // Lupe im Theme ruft $(form).submit() auf (jQuery, ohne submit-Event im Browser)
    window.addEventListener("click", function (e) {
      var lupe = e.target.closest && e.target.closest(".search-icon");
      if (lupe && !AUS) {
        var f = lupe.closest("form");
        var feld = f && f.querySelector('input[name="q"]');
        if (feld && istSuchfeld(feld) && norm(feld.value)) {
          e.preventDefault(); e.stopImmediatePropagation();
          absendenSicher(feld);
        }
        return;
      }
      if (drop && !drop.contains(e.target) && !istSuchfeld(e.target)) dropdownZu();
    }, true);
    window.addEventListener("focusin", function (e) {
      if (AUS || !istSuchfeld(e.target)) return;
      laden();
      if (norm(e.target.value).length >= 2) eingabe(e.target);
    }, true);
    // Schon beim Zeigen/Tippen auf die Suche mit dem Laden beginnen (spart Wartezeit)
    ["pointerover", "touchstart"].forEach(function (typ) {
      window.addEventListener(typ, function (e) {
        if (!ladeVersprechen && e.target.closest && e.target.closest("#showSearch, #formSearch, .search-form, [data-search-type]")) laden();
      }, { capture: true, passive: true });
    });
    window.addEventListener("resize", function () { if (aktivesFeld && drop && drop.style.display !== "none") positionieren(aktivesFeld); });
    window.addEventListener("scroll", function () { if (aktivesFeld && drop && drop.style.display !== "none") positionieren(aktivesFeld); }, true);
    window.addEventListener("popstate", function () {
      if (/^#suche=/.test(location.hash)) ergebnisseOeffnen(decodeURIComponent(location.hash.slice(7)), true);
      else ergebnisseSchliessen(true);
    });

    // Direkt auf /search/… oder mit #suche=… gelandet -> eigene Ergebnisse zeigen
    var m = location.pathname.match(/^\/search\/([^/]+)/);
    var start = m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : (/^#suche=/.test(location.hash) ? decodeURIComponent(location.hash.slice(7)) : "");
    if (start) laden().then(function () { ergebnisseOeffnen(start, !m); }, function () {});
  }

  // Die Suchliste (Index) wird erst geladen, wenn jemand sucht – nicht bei jedem Seitenaufruf.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", einhaengen);
  else einhaengen();
})();
