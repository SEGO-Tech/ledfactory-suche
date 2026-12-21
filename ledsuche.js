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
    this.leuchtmittelKat = null;
    this.kategorien.forEach(function (k) { if (!k.p && /^leuchtmittel$/i.test(k.t)) self.leuchtmittelKat = k.id; });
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

  /* ---- Idee 4: "Meinten Sie …?" bei 0 Treffern ---- */
  Maschine.prototype.vorschlag = function (q) {
    var self = this, qn = norm(q);
    var ws = qn.split(" ").filter(Boolean), neu = [], geaendert = false;
    ws.forEach(function (t) {
      if (self.stopp[t] || self.inv[t] || /^\d/.test(t) || Object.keys(self.passendeWoerter(t, false)).length) { neu.push(t); return; }
      var best = null, bestD = 99, bestN = 0, max = Math.min(3, Math.floor(t.length / 3) + 1);
      if (!self._kandidaten) {
        // Index-Wörter + Synonyme + Sonderregeln (z. B. "badezimmer" steht in keinem Produktnamen)
        var extra = Object.keys(self.syn).concat(Object.keys(self.vorne), Object.keys(self.weiter)).filter(function (k) { return k.indexOf(" ") < 0; });
        self._kandidaten = self.woerter.concat(extra.filter(function (k) { return !self.inv[k]; }));
      }
      for (var i = 0; i < self._kandidaten.length; i++) {
        var w = self._kandidaten[i];
        if (Math.abs(w.length - t.length) > max || /^\d/.test(w)) continue;
        var d = abstand(t, w, max);
        if (d > max) continue;
        var n = self.inv[w] ? Object.keys(self.inv[w]).length : 500;
        if (d < bestD || d === bestD && n > bestN) { best = w; bestD = d; bestN = n; }
      }
      geaendert = true;
      if (best) neu.push(best);       // unbekanntes Wort ersetzen …
    });                                // … oder (ohne Ersatz) weglassen
    if (!geaendert || !neu.length) return null;
    var v = neu.join(" ");
    if (v === qn) return null;
    var r = this.suchenEinfach(v);
    return r.produkte.length ? { q: v, n: r.produkte.length } : null;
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

  /* ---- Idee 3: Ersatz-Finder ("60W Glühbirne", "50W Halogen GU10", "Leuchtstoffröhre 58W") ---- */
  var ALT_TYPEN = [
    // [Muster im normalisierten Text, Anzeige, Standard-Sockel, Faktor min, Faktor max]
    [/halogenstab|stabhalogen|r7s/, "Halogenstab", "R7S", 0.1, 0.2],
    [/leuchtstoff|neonroehre|roehre|neonlampe/, "Leuchtstoffröhre", "T8", 0.35, 0.6],
    [/energiespar|sparlampe|kompaktleuchtstoff/, "Energiesparlampe", "E27", 0.5, 0.8],
    [/halogen/, "Halogen", "GU10", 0.1, 0.17],
    [/gluehbirne|gluehlampe|gluehbirn|birne|gluehfaden/, "Glühbirne", "E27", 0.1, 0.17]
  ];
  var LUMEN_GLUEH = [[25, 230], [40, 470], [60, 806], [75, 1055], [100, 1521], [150, 2452], [200, 3452]];
  function wattAusTitel(t) {
    var x = String(t).match(/(?:^|[^\d,.])(\d{1,4}(?:[,.]\d)?)\s?W(?!\/m)(?![a-z])/i);
    return x ? parseFloat(x[1].replace(",", ".")) : null;
  }
  Maschine.prototype.ersatzErkennen = function (q) {
    var qn = norm(q), typ = null;
    for (var i = 0; i < ALT_TYPEN.length; i++) if (ALT_TYPEN[i][0].test(qn)) { typ = ALT_TYPEN[i]; break; }
    if (!typ || /\bled\b/.test(qn)) return null;   // "LED Röhre" ist schon LED
    var w = qn.match(/(?:^|\s)(\d{1,4})(?:\s?w|\s?watt)(?=\s|$)/);
    var sockel = qn.match(/(?:^|\s)(e27|e14|gu10|gu5.3|mr16|mr11|g9|g4|r7s|t8|t5|e40|ar111|g53|gx53)(?=\s|$)/);
    if (!w && !sockel) return null;
    var watt = w ? +w[1] : null;
    var so = sockel ? sockel[1].toUpperCase() : typ[2];
    var e = { typ: typ[1], watt: watt, sockel: so, sockelAngenommen: !sockel };
    if (watt) {
      e.min = Math.max(1, Math.floor(watt * typ[3]));
      e.max = Math.max(e.min + 1, Math.ceil(watt * typ[4]));
      if (typ[1] === "Glühbirne") {
        for (var j = 0; j < LUMEN_GLUEH.length; j++) if (watt <= LUMEN_GLUEH[j][0]) { e.lumen = LUMEN_GLUEH[j][1]; break; }
      }
      if (typ[1] === "Leuchtstoffröhre") e.laenge = watt <= 18 ? "60 cm" : watt <= 36 ? "120 cm" : watt <= 58 ? "150 cm" : null;
    }
    e.text = "Ersatz für " + (watt ? watt + " W " : "") + typ[1] + ": LED" +
      (watt ? " mit ca. " + e.min + "–" + e.max + " W" : "") + (e.lumen ? " (ca. " + e.lumen + " Lumen)" : "") +
      ", Sockel " + so + (e.laenge ? ", Länge " + e.laenge : "") + "." +
      (e.sockelAngenommen && { E27: "E14", GU10: "GU5.3" }[so] ? " Anderer Sockel? Einfach mitschreiben, z. B. „" + (watt || 60) + "W " + typ[1] + " " + { E27: "E14", GU10: "GU5.3" }[so] + "“." : "");
    return e;
  };

  /* Hauptfunktion */
  Maschine.prototype.suchen = function (q, opt) {
    var e = this.ersatzErkennen(q);
    if (!e) {
      var r0 = this.suchenEinfach(q, opt);
      if (!r0.produkte.length && !r0.weiterleitung && norm(q).length >= 3) {
        var v = this.vorschlag(q);
        if (v) {
          // Wie bei Google: gleich die Ergebnisse für die korrigierte Suche zeigen
          var r1 = this.suchenEinfach(v.q, opt);
          r1.q = q;
          r1.korrigiert = v.q;
          return r1;
        }
      }
      return r0;
    }
    var self = this;
    var res = this.suchenEinfach(e.sockel + (e.laenge && e.sockel === "T8" ? " röhre" : ""), opt);
    var lmKat = this.leuchtmittelKat;
    var bewertet = res.produkte.map(function (p, i) {
      var s = res.scores[i].s;
      var w = wattAusTitel(p.t);
      if (e.min && w) s *= (w >= e.min && w <= e.max) ? 3 : (w >= e.min * 0.6 && w <= e.max * 1.5) ? 1.5 : 0.5;
      if (lmKat && p.k && p.k.indexOf(lmKat) >= 0) s *= 2;
      if (e.laenge && p.t.replace(/\s/g, "").indexOf(e.laenge.replace(/\s/g, "")) >= 0) s *= 1.5;
      return { p: p, s: s };
    });
    bewertet.sort(function (a, b) { return b.s - a.s; });
    res.produkte = bewertet.map(function (x) { return x.p; });
    res.scores = bewertet.map(function (x) { return { s: x.s }; });
    res.q = q;
    res.ersatz = e;
    return res;
  };
  Maschine.prototype.suchenEinfach = function (q, opt) {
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

  /* ---- Idee 2: Technik-Merkmale aus Produktname (und Beschreibung) lesen ---- */
  var GRUPPEN = [
    { id: "S", name: "Sockel" }, { id: "F", name: "Lichtfarbe" }, { id: "IP", name: "Schutzart" },
    { id: "W", name: "Leistung" }, { id: "V", name: "Spannung" }, { id: "L", name: "Länge" }
  ];
  var W_STUFEN = [[5, "bis 5 W"], [10, "6–10 W"], [20, "11–20 W"], [50, "21–50 W"], [100, "51–100 W"], [1e9, "über 100 W"],
    [5.01, "bis 5 W/m", 1], [10.01, "6–10 W/m", 1], [1e9, "über 10 W/m", 1]];
  var IP_STUFEN = ["nur innen (bis IP43)", "spritzwassergeschützt (IP44–IP65)", "wasserdicht (IP66–IP68)"];
  function ipStufe(n) { return IP_STUFEN[n < 44 ? 0 : n <= 65 ? 1 : 2]; }
  function merkmale(p) {
    if (p._m) return p._m;
    var t = p.t || "", d = (p.d || "").slice(0, 400), m = {}, x;
    function dazu(g, v) { (m[g] = m[g] || []).indexOf(v) < 0 && m[g].push(v); }
    x = t.match(/\b(E27|E14|GU10|GU5[.,]3|MR16|MR11|G9|G4|G13|AR111|GX53|B22|R7S|E40|G24|GU4|G53|T8|T5)\b/i) ||
        d.match(/\b(E27|E14|GU10|GU5[.,]3|MR16|MR11|G9|G4|G13|AR111|GX53|B22|R7S|E40|G24|GU4|G53)\b/i);
    if (x) dazu("S", x[1].toUpperCase().replace(",", "."));
    var tl = t.toLowerCase();
    if (/\brgb\b|rgbw|rgb\+|rgb-/.test(tl)) dazu("F", "RGB (farbig)");
    if (/\bcct\b|lichtfarbe einstellbar|farbtemperatur einstellbar|tunable/.test(tl)) dazu("F", "einstellbar (CCT)");
    if (/warm-kalt|dual-led|dual white/.test(tl)) dazu("F", "einstellbar (CCT)");
    else {
      // Name, sonst die Ausführungen in der Beschreibung ("Erhältlich in 3 Ausführungen: Warmweiß, Kaltweiß")
      var ausf = (d.match(/Ausführung(?:en)?:([^.]*)/i) || [])[1] || "";
      var farbtext = /warmwei|neutralwei|kaltwei/.test(tl) ? tl : (tl + " " + ausf.toLowerCase());
      if (/warmwei|warm wei|extra ?warm/.test(farbtext)) dazu("F", "Warmweiß");
      if (/neutralwei|naturwei|neutral wei/.test(farbtext)) dazu("F", "Neutralweiß");
      if (/kaltwei|tageslicht|kalt wei/.test(farbtext)) dazu("F", "Kaltweiß");
    }
    (t.match(/(?:^|[^\d])([1-9]\d{3})\s?K\b/g) || []).forEach(function (k) {
      var n = +k.replace(/\D/g, "");
      dazu("F", n <= 3300 ? "Warmweiß" : n < 5000 ? "Neutralweiß" : "Kaltweiß");
    });
    x = t.match(/\bIP\s?([0-6]\d)\b/i) || d.match(/\bIP\s?([0-6]\d)\b/i);
    if (x) dazu("IP", ipStufe(+x[1]));
    else if (/wasserdicht/.test(tl)) dazu("IP", IP_STUFEN[2]);
    else if (/spritzwasser|wetterfest|strahlwasser|feuchtraum|aussen|außen/.test(tl + " " + d.toLowerCase().slice(0, 120))) dazu("IP", IP_STUFEN[1]);
    x = t.match(/(?:^|[^\d,.])(\d{1,4}(?:[,.]\d)?)\s?W(\/m)?(?![a-z])/i);
    if (x) {
      var w = parseFloat(x[1].replace(",", ".")), proM = x[2] ? 1 : 0;
      for (var i = 0; i < W_STUFEN.length; i++) {
        if ((W_STUFEN[i][2] || 0) === proM && w <= W_STUFEN[i][0]) { dazu("W", W_STUFEN[i][1]); break; }
      }
    }
    (t.match(/(?:^|[^\d,.])(12|24|48|230)\s?V(?![a-z])/gi) || []).forEach(function (v) { dazu("V", v.replace(/\D/g, "") + " V"); });
    x = t.match(/(?:^|[^\d,.])(\d{1,3}(?:[,.]\d{1,2})?)\s?(m|cm)\b/i);
    if (x) {
      var cm = parseFloat(x[1].replace(",", ".")) * (x[2].toLowerCase() === "m" ? 100 : 1);
      if (cm >= 10) dazu("L", cm >= 100 ? (cm / 100).toString().replace(".", ",") + " m" : Math.round(cm) + " cm");
    }
    p._m = m;
    return m;
  }
  function laengeWert(v) { return parseFloat(v.replace(",", ".")) * (/ m$/.test(v) ? 100 : 1); }
  function wertSortieren(g, a, b) {
    if (g === "W") { var o = W_STUFEN.map(function (x) { return x[1]; }); return o.indexOf(a) - o.indexOf(b); }
    if (g === "L") return laengeWert(a) - laengeWert(b);
    if (g === "IP") return IP_STUFEN.indexOf(a) - IP_STUFEN.indexOf(b);
    if (g === "V") return parseFloat(a.replace(/\D/g, "")) - parseFloat(b.replace(/\D/g, ""));
    return 0;
  }
  if (window.LEDSuche) window.LEDSuche.merkmale = merkmale;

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
    ".lsx-facets{display:flex;flex-direction:column;gap:6px;margin:0 0 12px}",
    ".lsx-fg{display:flex;flex-wrap:wrap;gap:6px;align-items:center}",
    ".lsx-fg>span{font-size:12px;color:#666;min-width:80px;font-weight:600}",
    ".lsx-fg .lsx-chip{font-size:12px;padding:3px 9px;background:#fff}",
    ".lsx-fg .lsx-chip.on{background:#4c9c9b;color:#fff}",
    ".lsx-freset{font-size:12px;color:#4c9c9b;cursor:pointer;text-decoration:underline;background:none;border:0;padding:0}",
    "@media (max-width:600px){.lsx-fg{flex-wrap:nowrap;overflow-x:auto}.lsx-fg .lsx-chip{white-space:nowrap}.lsx-fg>span{min-width:70px}}",
    ".lsx-ersatz{background:#fff8e1;border-left:4px solid #f0b400;padding:8px 12px;font-size:13px;color:#333}",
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
  // Idee 1: Suchen (vor allem ohne Treffer) an Google Analytics melden – nur der Suchbegriff, keine Personendaten.
  // Jeder Begriff wird pro Seitenaufruf nur einmal gemeldet.
  var gemeldet = {};
  function begriff(q) { return String(q || "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 100); }
  function melden(q, n, wie) {
    var t = begriff(q);
    if (norm(t).length < 2 || gemeldet[t + "|" + wie]) return;
    gemeldet[t + "|" + wie] = 1;
    if (wie === "enter") gtagEvent("search", { search_term: t, ledsuche_treffer: n });
    if (n === 0 && !gemeldet[t + "|0"]) {
      gemeldet[t + "|0"] = 1;
      gtagEvent("suche_ohne_treffer", { search_term: t, ledsuche_art: wie });
    }
  }
  // Beim Tippen erst melden, wenn der Kunde 2 Sekunden nichts mehr ändert (sonst zählt "spie", "spieg" …)
  var meldeTimer = null;
  function spaeterMelden(holeWert, q, res) {
    clearTimeout(meldeTimer);
    if (res.produkte.length || res.weiterleitung) return;
    meldeTimer = setTimeout(function () { if (holeWert() === q) melden(q, 0, "tippen"); }, 2000);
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
    if (res.ersatz) html += '<div class="lsx-ersatz">💡 ' + esc(res.ersatz.text) + "</div>";
    if (res.korrigiert) html += '<div class="lsx-leer" style="padding:8px 14px 0;color:#555">Ergebnisse für <b>' + esc(res.korrigiert) + "</b></div>";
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
        (T.kontakt_link ? '<a data-wunsch="1" href="' + esc(T.kontakt_link) + '">' + esc(T.keine_treffer_hilfe) + "</a>" : "") + "</div>";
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
  function beliebteZeigen(feld) {
    var liste = (maschine && maschine.e.beliebte_suchen) || [];
    if (!liste.length) return;
    ladeHinweis(feld);
    drop.innerHTML = '<div class="lsx-h">Beliebte Suchen</div><div class="lsx-cats">' + liste.slice(0, 10).map(function (b) {
      return '<a class="lsx-chip" href="#" data-beliebt="1" data-vorschlag="' + esc(b) + '">' + esc(b) + "</a>";
    }).join("") + "</div>";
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
      var res = maschine.suchen(q, { live: true });
      dropdownZeigen(feld, res);
      spaeterMelden(function () { return feld.value; }, q, res);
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
    melden(q, res.produkte.length, "enter");
    if (res.weiterleitung) { window.location.href = res.weiterleitung; return true; }
    ergebnisseOeffnen(q);
    return true;
  }

  /* ---- Ergebnisseite (Ebene über dem Shop) ---- */
  var layer = null, zustand = null, layerQ = null;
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
        '<div class="lsx-wrap"><div class="lsx-info"></div><div class="lsx-cats lsx-fcats" style="padding:0;margin:10px 0"></div><div class="lsx-facets"></div>' +
        '<div class="lsx-bar"><label><input type="checkbox" class="lsx-lief"> ' + esc(T.nur_lieferbar) + '</label>' +
        '<select class="lsx-sort"><option value="r">Relevanz</option><option value="pa">Preis aufsteigend</option><option value="pd">Preis absteigend</option><option value="n">Name A–Z</option></select></div>' +
        '<div class="lsx-grid"></div><button class="lsx-btn lsx-mehr">' + esc(T.mehr) + "</button></div>";
      document.body.appendChild(layer);
      var inp = layer.querySelector(".lsx-top input");
      var t2 = null;
      inp.addEventListener("input", function () {
        clearTimeout(t2);
        t2 = setTimeout(function () { zustand.q = inp.value; zustand.kat = null; zustand.f = {}; zustand.n = PRO_SEITE; layerZeichnen(); }, 200);
      });
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { var r = maschine.suchen(inp.value); if (r.weiterleitung) location.href = r.weiterleitung; }
        if (e.key === "Escape") ergebnisseSchliessen();
      });
      layer.querySelector(".lsx-x").addEventListener("click", function () { ergebnisseSchliessen(); });
      layer.querySelector(".lsx-sort").addEventListener("change", function (e) { zustand.sort = e.target.value; zustand.n = PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-lief").addEventListener("change", function (e) { zustand.lief = e.target.checked; zustand.n = PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-mehr").addEventListener("click", function () { zustand.n += PRO_SEITE; layerZeichnen(); });
      layer.querySelector(".lsx-facets").addEventListener("click", function (e) {
        var c = e.target.closest("[data-fg]");
        if (e.target.closest(".lsx-freset")) { zustand.f = {}; zustand.n = PRO_SEITE; layerZeichnen(); return; }
        if (!c) return;
        e.preventDefault();
        var g = c.getAttribute("data-fg"), v = c.getAttribute("data-fv");
        var sel = zustand.f[g] = zustand.f[g] || {};
        if (sel[v]) delete sel[v]; else sel[v] = 1;
        if (!Object.keys(sel).length) delete zustand.f[g];
        zustand.n = PRO_SEITE;
        layerZeichnen();
      });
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
    zustand = { q: q, kat: null, sort: "r", lief: false, n: PRO_SEITE, f: {} };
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
    if (layerQ !== zustand.q) { layerQ = zustand.q; spaeterMelden(function () { return zustand && zustand.q; }, zustand.q, res); }
    var liste = res.produkte.slice();
    // Kategorie-Filter aus den Treffern
    var zaehl = {};
    liste.forEach(function (p) { (p.k || []).forEach(function (k) { zaehl[k] = (zaehl[k] || 0) + 1; }); });
    var filterKats = res.kategorien.filter(function (k) { return zaehl[k.id]; }).slice(0, 10);
    if (zustand.kat) liste = liste.filter(function (p) { return p.k && p.k.indexOf(zustand.kat) >= 0; });
    if (zustand.lief) liste = liste.filter(function (p) { return p.a; });
    // Technik-Filter: innerhalb einer Gruppe "oder", zwischen Gruppen "und"
    function passt(p, ohne) {
      var m = merkmale(p);
      return Object.keys(zustand.f).every(function (g) {
        if (g === ohne) return true;
        return (m[g] || []).some(function (v) { return zustand.f[g][v]; });
      });
    }
    var vorFacetten = liste;
    var facettenHtml = "";
    GRUPPEN.forEach(function (gr) {
      var basis = vorFacetten.filter(function (p) { return passt(p, gr.id); });
      var z = {}, mit = 0;
      basis.forEach(function (p) {
        var vs = merkmale(p)[gr.id];
        if (vs && vs.length) { mit++; vs.forEach(function (v) { z[v] = (z[v] || 0) + 1; }); }
      });
      var werte = Object.keys(z);
      var aktiv = zustand.f[gr.id];
      // nur sinnvolle Gruppen: mind. 2 Werte und mind. 20 % der Treffer haben das Merkmal (oder schon gewählt)
      if (!aktiv && (werte.length < 2 || mit < Math.max(2, basis.length * 0.2))) return;
      werte.sort(function (a, b) { return wertSortieren(gr.id, a, b) || z[b] - z[a]; });
      if (gr.id === "S" || gr.id === "F") werte.sort(function (a, b) { return z[b] - z[a]; });
      facettenHtml += '<div class="lsx-fg"><span>' + esc(gr.name) + "</span>" + werte.slice(0, 10).map(function (v) {
        return '<a class="lsx-chip' + (aktiv && aktiv[v] ? " on" : "") + '" data-fg="' + gr.id + '" data-fv="' + esc(v) + '">' + esc(v) + " (" + z[v] + ")</a>";
      }).join("") + "</div>";
    });
    if (Object.keys(zustand.f).length) facettenHtml += '<div><button class="lsx-freset">Technik-Filter zurücksetzen</button></div>';
    liste = liste.filter(function (p) { return passt(p); });
    layer.querySelector(".lsx-facets").innerHTML = facettenHtml;
    if (zustand.sort === "pa") liste.sort(function (a, b) { return a.pr - b.pr; });
    if (zustand.sort === "pd") liste.sort(function (a, b) { return b.pr - a.pr; });
    if (zustand.sort === "n") liste.sort(function (a, b) { return a.t.localeCompare(b.t, "de"); });

    var info = layer.querySelector(".lsx-info");
    if (!norm(zustand.q)) info.innerHTML = "";
    else if (!liste.length) {
      info.innerHTML = "<h2 style=\"margin:4px 0\">" + esc(T.keine_treffer) + "</h2>" +
        (T.kontakt_link ? '<p><a data-wunsch="1" style="color:#4c9c9b" href="' + esc(T.kontakt_link) + '">' + esc(T.keine_treffer_hilfe) + "</a></p>" : "");
    } else {
      info.innerHTML = "<h2 style=\"margin:4px 0\">" + liste.length + " Ergebnisse für „" + esc(zustand.q) + "“</h2>" +
        (res.ersatz ? '<div class="lsx-ersatz" style="margin:8px 0">💡 ' + esc(res.ersatz.text) + "</div>" : "") +
        (res.korrigiert ? '<p style="color:#555;margin:2px 0">Meinten Sie <b>' + esc(res.korrigiert) + "</b>? Es werden Ergebnisse dafür angezeigt.</p>" : "") +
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
      var vs = e.target.closest && e.target.closest("[data-vorschlag]");
      if (vs) {
        e.preventDefault(); e.stopImmediatePropagation();
        var neuQ = vs.getAttribute("data-vorschlag");
        if (vs.hasAttribute("data-beliebt")) gtagEvent("suche_beliebt_klick", { search_term: begriff(neuQ) });
        if (layer && layer.style.display !== "none") {
          zustand.q = neuQ; zustand.kat = null; zustand.f = {}; zustand.n = PRO_SEITE;
          layer.querySelector(".lsx-top input").value = neuQ; layerZeichnen();
        } else if (aktivesFeld) {
          aktivesFeld.value = neuQ; aktivesFeld.focus(); eingabe(aktivesFeld);
        }
        return;
      }
      if (e.target.closest && e.target.closest("[data-wunsch]")) {
        gtagEvent("suche_kundenwunsch", { search_term: begriff(zustand && layer && layer.style.display !== "none" ? zustand.q : (aktivesFeld && aktivesFeld.value)) });
      }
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
      var feld = e.target;
      aktivesFeld = feld;
      laden().then(function () {
        if (document.activeElement === feld && !norm(feld.value)) beliebteZeigen(feld);
      }, function () {});
      if (norm(feld.value).length >= 2) eingabe(feld);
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
