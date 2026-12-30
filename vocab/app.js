(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var LS = 'sf.vocab.v2';
  var ART_COLS = 6, ART_ROWS = 6, SHEET_V = '2';
  var STYLE = 'Educational cartoon illustration for an English vocabulary flashcard. Cute friendly cartoon characters, soft pastel colours (lavender, pink, yellow, mint), simple clean uncluttered background, flat modern vector style, thick soft outlines, warm friendly mood, square composition, one clear scene, no text, no letters, no words. Scene: ';
  var BUNDLED = {};      // lower word -> seed entry
  var state = null;
  var cur = null;        // item open in the card
  var cardToken = null;  // lifecycle token for the open card
  var practiceTimer = null;
  var view = 'mine';
  var filter = { kind: 'all', q: '' };
  var addType = 'word';
  var sheetCache = {};

  /* ---------------- storage ---------------- */
  function loadState() {
    try {
      var s = JSON.parse(localStorage.getItem(LS) || 'null');
      if (s && s.items) return s;
    } catch (e) {}
    return null;
  }
  function save() {
    try { localStorage.setItem(LS, JSON.stringify(state)); }
    catch (e) { toast('مساحة التخزين على التليفون اتملّت. امسحي كام صورة أو كام كلمة.'); }
  }
  function uid() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  /* ---------------- indexeddb (pictures) ---------------- */
  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      try {
        var r = indexedDB.open('sf-vocab-art', 1);
        r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains('b')) r.result.createObjectStore('b'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      } catch (e) { rej(e); }
    });
    return dbp;
  }
  function idbGet(k) {
    return db().then(function (d) {
      return new Promise(function (res) {
        try {
          var t = d.transaction('b').objectStore('b').get(k);
          t.onsuccess = function () { res(t.result || null); };
          t.onerror = function () { res(null); };
        } catch (e) { res(null); }
      });
    }).catch(function () { return null; });
  }
  function idbPut(k, v) {
    return db().then(function (d) {
      return new Promise(function (res) {
        try {
          var t = d.transaction('b', 'readwrite');
          t.objectStore('b').put(v, k);
          t.oncomplete = function () { res(true); };
          t.onerror = function () { res(false); };
        } catch (e) { res(false); }
      });
    }).catch(function () { return false; });
  }

  /* ---------------- helpers ---------------- */
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove('show'); }, 3200);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; } return h; }
  function placeholderUrl(word) {
    var l = String(word || '?').trim().charAt(0).toUpperCase() || '?';
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efe6fb"/><stop offset="1" stop-color="#fde8f0"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="196" r="98" fill="#ffffff" opacity=".75"/><text x="200" y="240" font-family="Arial,Helvetica,sans-serif" font-size="118" font-weight="bold" fill="#6C3FB5" text-anchor="middle">' + l + '</text></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  function timeoutFetch(url, ms, opts, extSignal) {
    var c = new AbortController();
    var t = setTimeout(function () { c.abort(); }, ms);
    if (extSignal) {
      if (extSignal.aborted) c.abort();
      else extSignal.addEventListener('abort', function () { clearTimeout(t); c.abort(); });
    }
    var o = Object.assign({ signal: c.signal }, opts || {});
    return fetch(url, o).then(function (r) { clearTimeout(t); return r; }, function (e) { clearTimeout(t); throw e; });
  }
  function getJSON(url, ms) {
    return timeoutFetch(url, ms || 9000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }

  /* ---------------- speech ---------------- */
  var voice = null;
  function pickVoice() {
    try {
      var vs = speechSynthesis.getVoices() || [];
      var want = ['Google US English', 'Samantha', 'Ava', 'Allison', 'Karen', 'Moira', 'Microsoft Aria'];
      for (var i = 0; i < want.length; i++) for (var j = 0; j < vs.length; j++) if (vs[j].name.indexOf(want[i]) === 0) return vs[j];
      for (var k = 0; k < vs.length; k++) if (/en[-_]US/i.test(vs[k].lang)) return vs[k];
      for (var m = 0; m < vs.length; m++) if (/^en/i.test(vs[m].lang)) return vs[m];
    } catch (e) {}
    return null;
  }
  try { speechSynthesis.onvoiceschanged = function () { voice = pickVoice(); }; voice = pickVoice(); } catch (e) {}
  // Android Chrome hangs when cancel() and speak() run in the same tick, and a
  // speak() queued for a card that is already closed still fires. Every call gets
  // a generation number: a newer call (or stopSpeak) makes older ones drop.
  var speechGen = 0;
  var speechWatch = null;
  function speechWatchdog() {
    clearTimeout(speechWatch);
    speechWatch = setTimeout(function () {
      try { if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel(); } catch (e) {}
    }, 20000);
  }
  function speak(text, rate) {
    if (!text) return;
    var gen = ++speechGen;
    try { speechSynthesis.cancel(); } catch (e) {}
    setTimeout(function () {
      if (gen !== speechGen) return;
      try {
        var u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-US'; u.rate = rate || 0.95; u.pitch = 1;
        if (!voice) voice = pickVoice();
        if (voice) u.voice = voice;
        u.onend = u.onerror = speechWatchdog;
        speechSynthesis.speak(u);
        speechWatchdog();
      } catch (e) { toast('الصوت مش شغال على المتصفح ده'); }
    }, 60);
  }
  function stopSpeak() { speechGen++; clearTimeout(speechWatch); try { speechSynthesis.cancel(); } catch (e) {} }

  /* ---------------- enrichment: bundled + live ---------------- */
  function findBundled(word) {
    var k = String(word || '').trim().toLowerCase();
    if (BUNDLED[k]) return BUNDLED[k];
    // try a simple singular/plural and "to X" clean-up
    var alt = k.replace(/^to\s+/, '').replace(/ies$/, 'y').replace(/s$/, '');
    if (BUNDLED[alt]) return BUNDLED[alt];
    return null;
  }
  function stripTags(x) {
    return String(x || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  }
  var BAD_DEF = /^(plural of|past tense of|past participle of|third-person singular|simple past|present participle|comparative of|superlative of|alternative form of|misspelling of|obsolete form of|form of)/i;
  var POS_OK = { noun: 1, verb: 1, adjective: 1, adverb: 1, phrase: 1, interjection: 1, preposition: 1, conjunction: 1, pronoun: 1 };
  var DM_POS = { n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', u: '' };
  var VOWELS = /[aeiouɑɒɔəɜɛɪʊʌæɚɝɐ]/;

  function arTrans(word) {
    var q = encodeURIComponent(word);
    return getJSON('https://api.mymemory.translated.net/get?q=' + q + '&langpair=en|ar', 9000)
      .then(function (j) {
        var t = j && j.responseData && j.responseData.translatedText;
        if (t && !/^MYMEMORY WARNING/i.test(t)) return cleanAr(t);
        return getJSON('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ar&dt=t&q=' + q, 9000)
          .then(function (g) { return g && g[0] ? g[0].map(function (x) { return x[0]; }).join('') : ''; });
      })
      .catch(function () { return ''; });
  }
  function cleanAr(t) {
    var parts = String(t).split(/\s*[,;،؛]\s*/).map(function (x) { return x.trim(); }).filter(Boolean);
    return parts.slice(0, 2).join('، ');
  }

  // Wiktionary: the part of speech and definition we trust most.
  function wikiDef(word) {
    return getJSON('https://en.wiktionary.org/api/rest_v1/page/definition/' + encodeURIComponent(word), 12000).then(function (j) {
      if (!j || !j.en) return null;
      for (var i = 0; i < j.en.length; i++) {
        var b = j.en[i], pos = String(b.partOfSpeech || '').toLowerCase();
        var defs = (b.definitions || []).map(function (d) {
          return {
            t: stripTags(d.definition).replace(/\s*\.mw-parser.*$/, '').trim(),
            ex: (d.parsedExamples || []).map(function (p) { return stripTags(p.example); }).filter(Boolean)
          };
        }).filter(function (d) { return d.t && d.t.length > 3 && !BAD_DEF.test(d.t) && !/mw-parser-output/.test(d.t); });
        if (defs.length) return { pos: POS_OK[pos] ? pos : '', def: defs[0].t, ex: defs[0].ex.slice(0, 2) };
      }
      return null;
    }).catch(function () { return null; });
  }

  // A real IPA transcription, US style when the dictionary gives one.
  function goodIpa(x) {
    if (!x) return '';
    var t = String(x).trim();
    if (!/^\/.+\/$/.test(t)) t = '/' + t.replace(/^\/|\/$/g, '') + '/';
    if (t.length > 30 || /[0-9A-Z]/.test(t) || /wikimedia|thumb|http|www/i.test(t)) return '';
    if (!VOWELS.test(t)) return '';
    return t;
  }
  function dictApi(word) {
    return getJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), 9000).then(function (j) {
      if (!j || !j[0]) return null;
      var e = j[0], out = { pos: '', def: '', ipa: '', ex: [], syn: [] };
      var ph = e.phonetics || [];
      var us = null;
      ph.forEach(function (p) { if (!us && /[-_]us\.mp3$/i.test(p.audio || '') && p.text) us = p; });
      out.ipa = goodIpa((us && us.text) || e.phonetic || ((ph.filter(function (p) { return p.text; })[0] || {}).text || ''));
      var m = (e.meanings || [])[0];
      if (m) {
        out.pos = String(m.partOfSpeech || '').toLowerCase();
        var d = (m.definitions || [])[0];
        if (d) { out.def = stripTags(d.definition); if (d.example) out.ex.push(d.example); }
        (m.definitions || []).forEach(function (dd) { if (dd.example && out.ex.length < 2) out.ex.push(dd.example); });
        out.syn = (m.synonyms || []).slice(0, 5);
      }
      return out;
    }).catch(function () { return null; });
  }
  function wikiIpa(word) {
    return timeoutFetch('https://en.wiktionary.org/api/rest_v1/page/html/' + encodeURIComponent(word), 16000)
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (h) {
        if (!h) return '';
        var i = h.indexOf('id="English"');
        var seg = i > 0 ? h.slice(i, i + 200000) : h;
        var m = seg.match(/\/[^\/<>\s]{2,32}\//g) || [];
        var c = m.map(goodIpa).filter(Boolean);
        if (!c.length) return '';
        return c.filter(function (x) { return /[ɚɝ]/.test(x); })[0] || c.filter(function (x) { return /oʊ/.test(x); })[0] || c[c.length - 1];
      }).catch(function () { return ''; });
  }
  function datamuse(word) {
    return Promise.all([
      getJSON('https://api.datamuse.com/words?rel_syn=' + encodeURIComponent(word) + '&max=8', 8000),
      getJSON('https://api.datamuse.com/words?sp=' + encodeURIComponent(word) + '&md=dp&max=1', 8000)
    ]).then(function (r) {
      var out = { syn: [], pos: '', def: '', tags: [] };
      var first = (r[1] || [])[0];
      if (first) {
        out.tags = first.tags || [];
        (first.defs || []).forEach(function (d) {
          var p = d.split('\t');
          if (p.length > 1 && !out.def) { out.def = p[1]; }
        });
        var t = out.tags.filter(function (x) { return DM_POS[x]; })[0];
        if (t) out.pos = DM_POS[t];
      }
      var seen = {};
      (r[0] || []).forEach(function (x) {
        var w = String(x.word || '').toLowerCase();
        if (!w || w === word.toLowerCase() || seen[w]) return;
        seen[w] = 1;
        if (out.syn.length < 5) out.syn.push(w);
      });
      return out;
    }).catch(function () { return { syn: [], pos: '', def: '', tags: [] }; });
  }

  var IPA = [['ɚ', 'er'], ['ɝ', 'ur'], ['ɐ', 'uh'], ['ɾ', 't'], ['ʔ', ''], ['ː', ''], ['ˑ', ''], ['ɡ', 'g'], ['ɹ', 'r'], ['ʧ', 'ch'], ['ʤ', 'j'], ['ʰ', ''], ['˞', 'r'],
    ['tʃ', 'ch'], ['dʒ', 'j'], ['ʃ', 'sh'], ['ʒ', 'zh'], ['θ', 'th'], ['ð', 'th'], ['ŋ', 'ng'],
    ['aɪ', 'y'], ['aʊ', 'ow'], ['eɪ', 'ay'], ['ɔɪ', 'oy'], ['oʊ', 'oh'], ['əʊ', 'oh'], ['eə', 'air'], ['ɪə', 'eer'], ['ʊə', 'oor'], ['iː', 'ee'], ['uː', 'oo'],
    ['ɑː', 'ah'], ['ɔː', 'aw'], ['ɜːr', 'ur'], ['ɜː', 'ur'], ['ər', 'er'], ['ɪr', 'eer'], ['ʊr', 'oor'],
    ['æ', 'a'], ['ə', 'uh'], ['ɪ', 'i'], ['ʊ', 'u'], ['ʌ', 'u'], ['ɛ', 'e'], ['ɒ', 'o'], ['ɔ', 'aw'],
    ['ɑ', 'ah'], ['ɜ', 'ur'], ['i', 'ee'], ['u', 'oo'], ['e', 'e'], ['o', 'oh'], ['a', 'a'],
    ['b', 'b'], ['d', 'd'], ['f', 'f'], ['g', 'g'], ['h', 'h'], ['j', 'y'], ['k', 'k'], ['l', 'l'],
    ['m', 'm'], ['n', 'n'], ['p', 'p'], ['r', 'r'], ['s', 's'], ['t', 't'], ['v', 'v'], ['w', 'w'], ['z', 'z']];
  function guideFromIpa(ipa) {
    if (!ipa) return '';
    var s = String(ipa).replace(/[\/\[\]]/g, '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var hit = null, three = s.substr(i, 3), two = s.substr(i, 2), one = s.charAt(i);
      for (var a = 0; a < IPA.length && !hit; a++) if (IPA[a][0] === three) hit = { k: 3, v: IPA[a][1] };
      for (var b = 0; b < IPA.length && !hit; b++) if (IPA[b][0] === two) hit = { k: 2, v: IPA[b][1] };
      for (var c = 0; c < IPA.length && !hit; c++) if (IPA[c][0] === one) hit = { k: 1, v: IPA[c][1] };
      if (hit) { out += hit.v; i += hit.k - 1; }
      else if (/[ˈˌ.\-]/.test(one)) out += '-';
    }
    out = out.replace(/-+/g, '-').replace(/^-|-$/g, '');
    if ((out.match(/[aeiouy]/gi) || []).length < 2) return '';
    return out.toUpperCase();
  }

  function enrich(word) {
    var b = findBundled(word);
    if (b) return Promise.resolve(Object.assign({}, b, { w: word }));
    var out = { w: word, pos: '', ar: '', def: '', ipa: '', guide: '', ex: [], col: [], syn: [], scene: '', live: true };
    return Promise.all([arTrans(word), wikiDef(word), dictApi(word), datamuse(word)]).then(function (r) {
      var ar = r[0] || '', wd = r[1], dd = r[2] || {}, dm = r[3] || {};
      out.ar = ar;
      // part of speech: Wiktionary first, then Datamuse's tags, then the other dictionary
      out.pos = (wd && wd.pos) || dm.pos || (POS_OK[dd.pos] ? dd.pos : '') || '';
      out.def = (wd && wd.def) || dd.def || dm.def || '';
      var exAll = ((wd && wd.ex && wd.ex.length) ? wd.ex : []).concat(dd.ex || []);
      var seenEx = {};
      var short = [], long = [];
      exAll.forEach(function (e) {
        var k = String(e).toLowerCase().trim();
        if (!k || seenEx[k]) return;
        seenEx[k] = 1;
        if (k.length <= 100) short.push(String(e).trim()); else long.push(String(e).trim());
      });
      out.ex = short.concat(long).slice(0, 2);
      out.syn = (dm.syn && dm.syn.length ? dm.syn : (dd.syn || [])).slice(0, 5);
      out.col = [];
      out.ipa = goodIpa(dd.ipa) || '';
      out.guide = guideFromIpa(out.ipa);
      out.scene = 'a simple scene that shows the meaning of "' + word + '"' + (out.def ? ': ' + out.def : '');
      for (var i = 0; i < out.syn.length; i++) {
        var cand = findBundled(out.syn[i]);
        if (cand && cand.art) { out.art = cand.art; out.scene = cand.scene || out.scene; break; }
      }
      return out;
    }).then(function (o) {
      if (o.ipa) return o;
      // no usable IPA from the first dictionary: try Wiktionary's page, once
      return wikiIpa(word).then(function (ip) { o.ipa = ip || ''; o.guide = guideFromIpa(o.ipa); return o; });
    });
  }

  /* ---------------- pictures ---------------- */
  function sheetUrl(n) {
    if (sheetCache[n]) return sheetCache[n];
    sheetCache[n] = (function () {
      var key = 'sheet' + SHEET_V + ':' + n;
      return idbGet(key).then(function (blob) {
        if (blob) return URL.createObjectURL(blob);
        return timeoutFetch('s' + n + '.webp?v=' + SHEET_V, 25000).then(function (r) {
          if (!r.ok) throw new Error('sheet');
          return r.blob();
        }).then(function (b) { return idbPut(key, b).then(function () { return URL.createObjectURL(b); }); });
      }).catch(function () { return null; });
    })();
    return sheetCache[n];
  }
  function paintTile(el, art, fallbackWord) {
    if (!art) { el.style.backgroundImage = 'url("' + placeholderUrl(fallbackWord) + '")'; el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center'; return; }
    el.style.backgroundImage = 'url("' + placeholderUrl(fallbackWord) + '")';
    el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
    sheetUrl(art[0] + 1).then(function (url) {
      if (!url) return;
      var i = art[1], col = i % ART_COLS, row = Math.floor(i / ART_COLS);
      el.style.backgroundImage = 'url("' + url + '")';
      el.style.backgroundSize = (ART_COLS * 100) + '% ' + (ART_ROWS * 100) + '%';
      el.style.backgroundPosition = (col * 100 / (ART_COLS - 1)) + '% ' + (row * 100 / (ART_ROWS - 1)) + '%';
    });
  }
  function paintBlob(el, b) {
    if (el._blobUrl) { try { URL.revokeObjectURL(el._blobUrl); } catch (e) {} }
    el._blobUrl = URL.createObjectURL(b);
    el.style.backgroundImage = 'url("' + el._blobUrl + '")';
    el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
  }
  var genBusy = 0;
  function generatedArt(item, el, tok) {
    tok = tok || cardToken;
    var key = 'gen:' + String(item.w).toLowerCase();
    var note = $('artNote');
    function alive() { return tok && tok.alive && cur && cur.w === item.w; }
    function say(msg) { if (!alive() || !note) return; note.textContent = msg; note.classList.remove('hidden'); }
    function done() { el.classList.remove('loading'); if (note && alive()) note.classList.add('hidden'); }
    idbGet(key).then(function (blob) {
      if (!alive()) { el.classList.remove('loading'); return; }
      if (blob) { paintBlob(el, blob); done(); return; }
      if (genBusy > 0) { say('الصورة هتظهر لما تفتحي الكارت تاني بعد شوية.'); el.classList.remove('loading'); return; }
      genBusy++;
      var ac = new AbortController();
      if (tok) tok.ac = ac;
      var scene = item.scene || ('a simple scene that shows the meaning of "' + item.w + '"' + (item.def ? ': ' + item.def : ''));
      var url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(STYLE + scene) + '?width=384&height=384&nologo=true&seed=' + hash(String(item.w));
      el.classList.add('loading');
      say('بترسم الصورة…');
      function finish() { genBusy = Math.max(0, genBusy - 1); el.classList.remove('loading'); }
      function attempt(n) {
        if (!alive()) { finish(); return; }
        timeoutFetch(url, 30000, null, ac.signal).then(function (r) {
          if (r.status === 402 || r.status === 429) {
            return r.text().then(function (t) {
              var m = /Retry after (\d+)s/.exec(t);
              var wait = m ? Math.min(parseInt(m[1], 10), 60) : 25;
              if (n < 1 && alive()) {
                say('الصورة هتظهر لوحدها كمان ' + (wait + 1) + ' ثانية…');
                practiceTimer = setTimeout(function () { attempt(n + 1); }, (wait + 1) * 1000);
                return null;
              }
              say('الخدمة المجانية مشغولة دلوقتي. جرّبي تفتحي الكارت تاني بعد شوية.');
              return null;
            });
          }
          if (!r.ok) throw new Error('gen');
          return r.blob();
        }).then(function (b) {
          if (!b || !alive()) { finish(); return; }
          return idbPut(key, b).then(function () { if (alive()) { paintBlob(el, b); done(); } finish(); });
        }).catch(function () {
          if (!alive()) { finish(); return; }
          say('مفيش صورة للكلمة دي دلوقتي. دوسي على الصورة تحاولي تاني.');
          finish();
        });
      }
      attempt(0);
    }).catch(function () { el.classList.remove('loading'); });
  }

  function tileInto(el, art, word) {
    el.innerHTML = '';
    el.style.background = 'transparent';
    el.style.backgroundImage = 'none';
    if (!art) {
      el.style.backgroundImage = 'url("' + placeholderUrl(word) + '")';
      el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
      return;
    }
    sheetUrl(art[0] + 1).then(function (url) {
      if (!url) {
        el.style.backgroundImage = 'url("' + placeholderUrl(word) + '")';
        el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
        return;
      }
      var i = art[1], col = i % ART_COLS, row = Math.floor(i / ART_COLS);
      el.style.position = 'relative';
      el.style.overflow = 'hidden';
      el.innerHTML = '<img alt="" src="' + url + '" style="position:absolute;max-width:none;width:' + (ART_COLS * 100) + '%;height:' + (ART_ROWS * 100) + '%;left:' + (-col * 100) + '%;top:' + (-row * 100) + '%;border-radius:0">';
    });
  }

  /* ---------------- seed ---------------- */
  function seed() {
    return timeoutFetch('words.json', 20000).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || !j.words) return false;
      var now = Date.now();
      j.words.forEach(function (w, i) {
        BUNDLED[w.w.toLowerCase()] = w;
        state.items.push({
          id: 'b' + i, w: w.w, type: w.w.indexOf(' ') > 0 ? 'phrase' : 'word',
          pos: w.pos || '', ar: w.ar || '', def: w.def || '', ipa: w.ipa || '', guide: w.guide || '',
          ex: w.ex || [], col: w.col || [], syn: w.syn || [], scene: w.scene || '',
          art: w.art || null, note: '', collection: 'mine', cats: [],
          favorite: false, learned: false, added: now - (j.words.length - i) * 1000, seen: 0
        });
      });
      state.seeded = true;
      save();
      return true;
    }).catch(function () { return false; });
  }

  /* ---------------- rendering ---------------- */
  function collections() { return state.collections || []; }
  function colName(id) { var c = collections().filter(function (x) { return x.id === id; })[0]; return c ? c.name : 'قاموسي'; }

  function visibleItems() {
    var q = filter.q.trim().toLowerCase();
    return state.items.filter(function (it) {
      if (filter.kind === 'fav' && !it.favorite) return false;
      if (filter.kind === 'learned' && !it.learned) return false;
      if (filter.kind === 'todo' && it.learned) return false;
      if (filter.kind.indexOf('col:') === 0 && it.collection !== filter.kind.slice(4)) return false;
      if (!q) return true;
      return (it.w + ' ' + it.ar + ' ' + (it.def || '') + ' ' + (it.note || '')).toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) { return b.added - a.added; });
  }

  function renderFilters() {
    var box = $('filters');
    var bits = [['all', 'الكل'], ['todo', 'لسه بتتعلميها'], ['fav', '⭐ مفضلة'], ['learned', '✅ اتعلمتها']];
    collections().forEach(function (c) { bits.push(['col:' + c.id, c.name]); });
    box.innerHTML = bits.map(function (b) {
      return '<button class="chip-btn" type="button" data-kind="' + esc(b[0]) + '" aria-current="' + (filter.kind === b[0]) + '">' + esc(b[1]) + '</button>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (b) {
      b.onclick = function () { filter.kind = b.getAttribute('data-kind'); renderFilters(); renderList(); };
    });
  }

  function renderList() {
    var items = visibleItems();
    var g = $('grid');
    $('count').textContent = state.items.length + ' كلمة';
    $('emptyBox').classList.toggle('hidden', items.length > 0);
    g.innerHTML = items.map(function (it) {
      return '<button class="tile" type="button" data-id="' + esc(it.id) + '">' +
        '<span class="thumb" data-art="' + esc(it.id) + '"></span>' +
        '<span class="tw">' + esc(it.w) + '</span>' +
        '<span class="ta">' + esc(it.ar || '…') + '</span></button>';
    }).join('');
    Array.prototype.forEach.call(g.querySelectorAll('.tile'), function (t) {
      t.onclick = function () { openCard(t.getAttribute('data-id')); };
    });
    Array.prototype.forEach.call(g.querySelectorAll('.thumb'), function (th) {
      var it = state.items.filter(function (x) { return x.id === th.getAttribute('data-art'); })[0];
      if (!it) return;
      if (it.art) { paintTile(th, it.art, it.w); return; }
      (function (el, w) {
        el.style.backgroundImage = 'url("' + placeholderUrl(w) + '")';
        el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
        idbGet('gen:' + String(w).toLowerCase()).then(function (b) {
          if (!b) return;
          el.style.backgroundImage = 'url("' + URL.createObjectURL(b) + '")';
          el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
        });
      })(th, it.w);
    });
  }

  /* ---------------- practice: say it, write it, and your own sentence ---------------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null;
  var micTimer = null;

  function lev(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length, prev = [], i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      var cur2 = [i];
      for (j = 1; j <= n; j++) cur2[j] = Math.min(prev[j] + 1, cur2[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
      prev = cur2;
    }
    return prev[n];
  }
  var CONTR = [["won't", "will not"], ["can't", "can not"], ["cannot", "can not"], ["don't", "do not"], ["doesn't", "does not"],
    ["didn't", "did not"], ["isn't", "is not"], ["aren't", "are not"], ["wasn't", "was not"], ["weren't", "were not"],
    ["haven't", "have not"], ["hasn't", "has not"], ["hadn't", "had not"], ["i'm", "i am"], ["you're", "you are"],
    ["we're", "we are"], ["they're", "they are"], ["it's", "it is"], ["that's", "that is"], ["he's", "he is"], ["she's", "she is"],
    ["i've", "i have"], ["you've", "you have"], ["we've", "we have"], ["they've", "they have"], ["i'll", "i will"],
    ["you'll", "you will"], ["we'll", "we will"], ["they'll", "they will"], ["i'd", "i would"], ["let's", "let us"],
    ["gonna", "going to"], ["wanna", "want to"], ["gotta", "got to"]];
  function norm(s) {
    var t = ' ' + String(s || '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
    CONTR.forEach(function (c) { t = t.split(' ' + c[0] + ' ').join(' ' + c[1] + ' '); });
    return t.replace(/\s+/g, ' ').trim();
  }
  function pracSay(html, cls) {
    var f = $('pracFeed');
    f.className = 'pracfeed ' + (cls || '');
    f.innerHTML = html;
    f.classList.remove('hidden');
  }
  function renderMine() {
    var box = $('ownList');
    if (!box) return;
    var mine = (cur && cur.mine) || [];
    box.innerHTML = mine.slice(-4).reverse().map(function (m) {
      var cls = m.ok === true ? 'good' : (m.ok === false ? 'bad' : 'wait');
      return '<div class="mine ' + cls + '"><div class="s">' + esc(m.s) + '</div>' +
        (m.fixed && m.fixed !== m.s ? '<div class="fx">تصحيح: ' + esc(m.fixed) + '</div>' : '') +
        (m.ok === null || m.ok === undefined ? '<div class="fx">مستنية نت عشان أتأكد منها</div>' : '') +
        '</div>';
    }).join('');
  }
  function openPractice() {
    if (!cur) return;
    $('prac').classList.remove('hidden');
    $('pracQ').textContent = cur.ar || cur.def || '';
    $('pracInput').value = '';
    $('ownInput').value = '';
    $('pracFeed').classList.add('hidden');
    $('ownFeed').classList.add('hidden');
    renderMine();
    paintRep();
    speak(cur.w, 0.9);
    clearTimeout(practiceTimer);
    practiceTimer = setTimeout(function () { if (cur) repSay(); }, 1900);
  }
  function judgeWord(text, source) {
    if (!cur) return;
    var want = norm(cur.w), got = norm(text);
    if (!got) { pracSay('مسمعتش حاجة. جرّبي تاني أو اكتبي الكلمة.', 'no'); return; }
    var exact = got === want;
    var near = !exact && want.length >= 4 && lev(got, want) <= 1;
    var ok = exact || near;
    if (exact) pracSay('✅ صح! <b>' + esc(cur.w) + '</b>', 'ok');
    else if (near) pracSay('✅ قريبة قوي. الصح: <b>' + esc(cur.w) + '</b><br><span class="fine">اللي ' + (source === 'voice' ? 'اتقال' : 'اتكتب') + ': ' + esc(text) + '</span>', 'ok');
    else pracSay('❌ لأ. الصح: <b>' + esc(cur.w) + '</b><br><span class="fine">اللي ' + (source === 'voice' ? 'اتقال' : 'اتكتب') + ': ' + esc(text) + '</span>', 'no');
    markAnswer(cur, ok);
    save();
    speak(cur.w, 0.85);
  }
  function startMic() {
    if (!cur) return;
    var btn = $('pracMic');
    if (!SR) { pracSay('المتصفح ده مش بيدعم الكلام. اكتبي الكلمة في الخانة تحت.', 'no'); $('pracInput').focus(); return; }
    btn.disabled = true;
    pracSay('بسمعك… اتكلمي', '');
    var got = '';
    function go() {
      try {
        rec = new SR();
        rec.lang = 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 3;
        rec.continuous = false;
        rec.onresult = function (e) {
          clearTimeout(micTimer);
          for (var i = 0; i < e.results.length; i++) {
            for (var j = 0; j < e.results[i].length; j++) got += ' ' + e.results[i][j].transcript;
          }
        };
        rec.onerror = function (e) {
          btn.disabled = false;
          var err = e && e.error;
          if (err === 'not-allowed' || err === 'service-not-allowed') {
            pracSay('المايك مقفول. دوسي على علامة القفل جنب عنوان الصفحة ← المايكروفون ← السماح، أو اكتبي الكلمة في الخانة.', 'no');
          } else if (err === 'no-speech') {
            pracSay('مسمعتش حاجة. جرّبي تاني واتكلمي أوضح، أو اكتبي الكلمة.', 'no');
          } else {
            pracSay('الصوت مش راضي يشتغل (' + esc(err || '') + '). اكتبي الكلمة في الخانة تحت.', 'no');
          }
          got = '';
        };
        rec.onend = function () {
          clearTimeout(micTimer);
          btn.disabled = false;
          if (got.trim()) judgeWord(got, 'voice');
          else if ($('pracFeed').classList.contains('hidden')) pracSay('مسمعتش حاجة. جرّبي تاني، أو اكتبي الكلمة.', 'no');
        };
        rec.start();
        // a recogniser that never reports back must not leave the card stuck on
        // «بسمعك»: give it 9s, then stop it and say what to do.
        clearTimeout(micTimer);
        micTimer = setTimeout(function () {
          if (!rec) return;
          try { rec.abort(); } catch (e) {}
          rec = null;
          btn.disabled = false;
          if (String($('pracFeed').textContent || '').indexOf('بسمعك') === 0) {
            pracSay('مسمعتش حاجة. اتأكدي إن المايك مسموح للتطبيق، أو اكتبي الكلمة في الخانة تحت.', 'no');
          }
        }, 9000);
      } catch (err) {
        btn.disabled = false;
        pracSay('الصوت مش راضي يشتغل. اكتبي الكلمة في الخانة تحت.', 'no');
      }
    }
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (st) {
        try { st.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
        go();
      }, function () {
        btn.disabled = false;
        pracSay('المايك مقفول للتطبيق ده. من كروم: علامة القفل جنب العنوان ← المايكروفون ← السماح، وبعدها جرّبي تاني. أو اكتبي الكلمة في الخانة.', 'no');
      });
    } else go();
  }

  /* ---- repeat after me: model sentence, her voice, a percentage ---- */
  function wordScore(target, heard) {
    var T = norm(target).split(' ').filter(Boolean);
    var H = norm(heard).split(' ').filter(Boolean);
    var used = [], matched = 0, missing = [], near = [];
    for (var j = 0; j < H.length; j++) used[j] = false;
    T.forEach(function (tw) {
      var best = -1, bestD = 99;
      for (var j = 0; j < H.length; j++) {
        if (used[j]) continue;
        var d = lev(tw, H[j]);
        if (d < bestD) { bestD = d; best = j; }
      }
      var ok = best > -1 && (bestD === 0 || (tw.length >= 4 && bestD <= 1));
      if (ok) { used[best] = true; matched++; }
      else if (best > -1 && tw.length >= 5 && bestD <= 2) { used[best] = true; near.push(tw); }
      else missing.push(tw);
    });
    return { pct: T.length ? Math.round(matched * 100 / T.length) : 0, missing: missing, near: near, total: T.length };
  }
  function repSentence() {
    if (!cur) return '';
    var best = '';
    (cur.ex || []).forEach(function (e) {
      var n = String(e).split(/\s+/).length;
      if (n >= 4 && String(e).length > best.length) best = String(e);
    });
    if (best) return best;
    var w = String(cur.w || '').replace(/^to\s+/, '');
    var pos = String(cur.pos || '').toLowerCase();
    if (pos.indexOf('verb') === 0 || /^to\s/.test(String(cur.w || ''))) return 'I ' + w + ' it every day.';
    if (pos.indexOf('adj') === 0) return 'It is very ' + w + ' today.';
    if (pos.indexOf('adv') === 0) return 'She did it ' + w + '.';
    return 'This is a ' + w + '.';
  }
  function paintRep() {
    var box = $('repSentence');
    if (box) box.textContent = repSentence();
    var f = $('repFeed');
    if (f) f.classList.add('hidden');
  }
  function repSay() {
    if (!cur) return;
    speak('كرري الجملة دي ورايا. ' + repSentence(), 0.85);
  }
  function repScore(heard, conf) {
    if (!cur) return;
    var target = repSentence();
    var res = wordScore(target, heard);
    var f = $('repFeed');
    var pct = res.pct;
    var weak = (typeof conf === 'number' && conf > 0 && conf < 0.55);
    if (pct < 100 && (weak || (res.near.length && !res.missing.length))) {
      // the phone's recogniser is the weak link here: ask her to say it again
      // instead of giving her a score that is really a listening error
      f.className = 'repfeed fix';
      f.innerHTML = '<div class="pct">' + pct + '٪</div>' +
        '<div class="fine">السماع مش دقيق. اللي سمعته: ' + esc(heard) + '</div>' +
        (res.near.length ? '<div class="fine">كلمات قريبة: ' + res.near.map(function (m) { return esc(m); }).join('، ') + '</div>' : '') +
        '<div class="fine">جرّبي تاني بصوت أوضح، أو قربي الموبايل من بقك.</div>' +
        '<button class="act go" id="repAgain" type="button">جرّبي تاني</button>';
      f.classList.remove('hidden');
      var ag = $('repAgain');
      if (ag) ag.onclick = function () { repSay(); setTimeout(startRep, 2600); };
      return;
    }
    var tone = pct >= 85 ? 'ok' : (pct >= 60 ? 'fix' : 'no');
    var missed = res.missing.length ? '<div class="fine">اللي ناقص: ' + res.missing.map(function (m) { return '<b>' + esc(m) + '</b>'; }).join('، ') + '</div>' : '<div class="fine">كل الكلمات اتقالت.</div>';
    f.className = 'repfeed ' + tone;
    f.innerHTML = '<div class="pct">' + pct + '٪</div><div class="bar2"><span style="width:' + pct + '%"></span></div>' + missed +
      '<div class="fine">اللي سمعته: ' + esc(heard) + '</div>' +
      (pct < 85 ? '<button class="act go" id="repAgain" type="button">جرّبي تاني</button>' : '');
    f.classList.remove('hidden');
    var again = $('repAgain');
    if (again) again.onclick = function () { repSay(); setTimeout(startRep, 2600); };
    cur.rep = cur.rep || [];
    cur.rep.push({ pct: pct, ts: Date.now() });
    cur.repBest = Math.max(cur.repBest || 0, pct);
    markAnswer(cur, pct >= 85);
    save();
    if (pct >= 85) speak('برافو', 0.95);
  }
  var repFinal = '', repInterim = '', repConf = 0, repSilence = null;
  function repPaint() {
    var f = $('repFeed');
    f.className = 'repfeed listening';
    f.innerHTML = '<div class="fine">بسمعك… اتكلمي عادي وانا هسجل</div>' +
      '<div class="live">' + esc((repFinal + ' ' + repInterim).trim() || '…') + '</div>' +
      '<button class="act" id="repDone" type="button">خلصت</button>';
    f.classList.remove('hidden');
    var d = $('repDone');
    if (d) d.onclick = function () { finishRep(); };
  }
  function finishRep() {
    clearTimeout(repSilence);
    var heard = (repFinal + ' ' + repInterim).trim();
    try { if (rec) { rec.onend = null; rec.stop(); } } catch (e) {}
    rec = null;
    var btn = $('repRec');
    if (btn) btn.disabled = false;
    if (!heard) {
      var f = $('repFeed');
      f.className = 'repfeed no';
      f.textContent = 'مسمعتش حاجة. دوسي «سجلي» واتكلمي تاني، وقربي الموبايل من بقك.';
      f.classList.remove('hidden');
      return;
    }
    repScore(heard, repConf);
  }
  function startRep() {
    if (!cur) return;
    var btn = $('repRec');
    if (!SR) {
      var f0 = $('repFeed');
      f0.className = 'repfeed no';
      f0.textContent = 'المتصفح ده مش بيدعم الكلام. اكتبي الجملة في الخانة تحت.';
      f0.classList.remove('hidden');
      return;
    }
    repFinal = ''; repInterim = ''; repConf = 0;
    btn.disabled = true;
    repPaint();
    function go() {
      try {
        rec = new SR();
        rec.lang = 'en-US';
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 3;
        rec.onresult = function (e) {
          clearTimeout(micTimer);
          repInterim = '';
          for (var i = e.resultIndex; i < e.results.length; i++) {
            var r = e.results[i];
            if (r.isFinal) {
              repFinal += ' ' + r[0].transcript;
              if (typeof r[0].confidence === 'number' && r[0].confidence > 0) repConf = Math.max(repConf, r[0].confidence);
            } else {
              repInterim += ' ' + r[0].transcript;
            }
          }
          repPaint();
          // stop by itself once she has stopped talking for a moment
          clearTimeout(repSilence);
          repSilence = setTimeout(function () { if (repFinal.trim()) finishRep(); }, 2200);
        };
        rec.onerror = function (e) {
          clearTimeout(micTimer);
          btn.disabled = false;
          var err = e && e.error;
          if (err === 'no-speech') { return; }   // keep the mic open; she may just be thinking
          var f = $('repFeed');
          f.className = 'repfeed no';
          f.textContent = (err === 'not-allowed' || err === 'service-not-allowed')
            ? 'المايك مقفول. دوسي على علامة القفل جنب العنوان ← المايكروفون ← السماح، وبعدين سجلي تاني.'
            : 'السماع وقف (' + (err || '') + '). دوسي «سجلي» تاني.';
          f.classList.remove('hidden');
        };
        rec.onend = function () {
          clearTimeout(micTimer);
          btn.disabled = false;
          var heard = (repFinal + ' ' + repInterim).trim();
          if (heard) { if (rec) { rec = null; repScore(heard, repConf); } }
        };
        rec.start();
        clearTimeout(micTimer);
        micTimer = setTimeout(function () {
          if (!rec) return;
          try { rec.abort(); } catch (e) {}
          rec = null;
          btn.disabled = false;
          if (!(repFinal + repInterim).trim()) {
            var f = $('repFeed');
            f.className = 'repfeed no';
            f.textContent = 'مسمعتش حاجة. اتأكدي إن المايك مسموح للتطبيق، وبعدين دوسي «سجلي» تاني.';
            f.classList.remove('hidden');
          }
        }, 30000);
      } catch (err) {
        btn.disabled = false;
        var f = $('repFeed');
        f.className = 'repfeed no'; f.textContent = 'الصوت مش راضي يشتغل. جرّبي تاني.'; f.classList.remove('hidden');
      }
    }
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (st) {
        try { st.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
        go();
      }, function () {
        btn.disabled = false;
        var f = $('repFeed');
        f.className = 'repfeed no';
        f.textContent = 'المايك مقفول للتطبيق ده. من كروم: علامة القفل جنب العنوان ← المايكروفون ← السماح، وبعدين سجلي تاني.';
        f.classList.remove('hidden');
      });
    } else go();
  }

  function ownFix(txt, tok) {
    return timeoutFetch('https://api.languagetool.org/v2/check', 12000, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'text=' + encodeURIComponent(txt) + '&language=en-US'
    }, tok && tok.ac ? tok.ac.signal : null).then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (j) {
      if (!j) throw new Error('lt');
      var ms = (j.matches || []).slice(0, 8);
      var fixed = txt;
      ms.slice().sort(function (a, b) { return b.offset - a.offset; }).forEach(function (m) {
        if (m.replacements && m.replacements.length) {
          fixed = fixed.slice(0, m.offset) + m.replacements[0].value + fixed.slice(m.offset + m.length);
        }
      });
      return { fixed: fixed, issues: ms.map(function (m) { return m.message; }) };
    });
  }
  function saveMine(entry) {
    if (!cur) return;
    cur.mine = (cur.mine || []).concat([entry]).slice(-20);
    save();
    renderMine();
  }
  function ownCheck() {
    if (!cur) return;
    var txt = String($('ownInput').value || '').trim();
    var fb = $('ownFeed');
    function say(msg, cls) { fb.className = 'ownfeed ' + (cls || ''); fb.innerHTML = msg; fb.classList.remove('hidden'); }
    if (txt.split(/\s+/).length < 3) { say('اكتبي جملة كاملة فيها الكلمة (٣ كلمات على الأقل).', 'no'); return; }
    var base = norm(cur.w).replace(/^to\s+/, '');
    var rx = new RegExp('\\b' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(s|es|ed|d|ing)?\\b', 'i');
    if (!rx.test(txt) && lev(norm(txt), base) > 1) {
      say('الجملة مفيهاش كلمة <b>' + esc(cur.w) + '</b>. جرّبي تاني.', 'no');
      return;
    }
    var tok = cardToken;
    var w = cur.w;
    say('بصحّح الجملة…');
    ownFix(txt, tok).then(function (res) {
      if (!tok || !tok.alive) return;
      if (!res.issues.length) {
        say('✅ جملتك صح: <b>' + esc(txt) + '</b>', 'ok');
        saveMine({ s: txt, fixed: txt, ok: true, ts: Date.now() });
        speak(txt, 0.9);
      } else {
        say('تصحيح: <b>' + esc(res.fixed) + '</b><br><span class="fine">' + res.issues.slice(0, 3).map(function (m) { return esc(m); }).join('<br>') + '</span>', 'fix');
        saveMine({ s: txt, fixed: res.fixed, ok: false, ts: Date.now() });
        speak(res.fixed, 0.9);
      }
    }).catch(function () {
      if (!tok || !tok.alive) return;
      say('محتاجة نت عشان أصحّح. جملتك اتحفظت وهصححها أول ما النت يرجع.', 'no');
      saveMine({ s: txt, fixed: '', ok: null, ts: Date.now() });
      state.ownPending = (state.ownPending || []).concat([{ id: cur.id, s: txt }]).slice(-20);
      save();
    });
  }
  function flushOwn() {
    var q = (state && state.ownPending) || [];
    if (!q.length) return;
    var one = q.shift();
    state.ownPending = q;
    save();
    ownFix(one.s, null).then(function (res) {
      var it = state.items.filter(function (x) { return x.id === one.id; })[0];
      if (it) {
        var ok = !res.issues.length;
        it.mine = (it.mine || []).map(function (m) { return (m.s === one.s && (m.ok === null || m.ok === undefined)) ? { s: m.s, fixed: res.fixed, ok: ok, ts: m.ts } : m; });
        save();
        if (cur && cur.id === it.id) renderMine();
      }
    }).catch(function () {
      state.ownPending = (state.ownPending || []).concat([one]);
      save();
    }).then(function () { setTimeout(flushOwn, 2500); });
  }

  /* ---------------- card ---------------- */
  function openCard(id) {
    var it = state.items.filter(function (x) { return x.id === id; })[0];
    if (!it) return;
    if (cardToken) { cardToken.alive = false; if (cardToken.ac) { try { cardToken.ac.abort(); } catch (e) {} } }
    cardToken = { alive: true, ac: null };
    cur = it;
    it.seen = (it.seen || 0) + 1; save();
    $('cardWord').textContent = it.w;
    $('cardPos').textContent = it.pos || '';
    $('cardPos').style.display = it.pos ? 'inline-block' : 'none';
    $('cardIpa').textContent = it.ipa || '';
    var gv = (String(it.guide || '').match(/[aeiouy]/gi) || []).length;
    $('cardGuide').textContent = (it.guide && gv >= 2 && it.guide.length >= 4) ? 'نطق تقريبي: ' + it.guide : '';
    $('cardAr').textContent = it.ar || '…';
    $('cardDef').textContent = it.def || '—';
    $('secDef').classList.toggle('hidden', !it.def);
    $('cardEx').innerHTML = (it.ex && it.ex.length) ? it.ex.map(function (e) { return '<div class="ex">' + esc(e) + '</div>'; }).join('') : '';
    $('secEx').classList.toggle('hidden', !(it.ex && it.ex.length));
    $('cardCol').innerHTML = (it.col || []).map(function (c) { return '<span class="pill">' + esc(c) + '</span>'; }).join('');
    $('secCol').classList.toggle('hidden', !(it.col && it.col.length));
    $('cardSyn').innerHTML = (it.syn || []).map(function (c) { return '<span class="pill syn">' + esc(c) + '</span>'; }).join('');
    $('secSyn').classList.toggle('hidden', !(it.syn && it.syn.length));
    $('cardNote').textContent = it.note || '';
    $('secNote').classList.toggle('hidden', !it.note);
    $('actFav').setAttribute('aria-pressed', it.favorite ? 'true' : 'false');
    $('actLearned').setAttribute('aria-pressed', it.learned ? 'true' : 'false');
    $('cardMeta').textContent = 'المجموعة: ' + colName(it.collection) + (it.cats && it.cats.length ? ' · تصنيف: ' + it.cats.join('، ') : '');
    $('cardDetails').classList.remove('hidden');
    $('cardFlip').textContent = 'اقلب الكارت';
    var art = $('cardArt');
    $('artNote').classList.add('hidden');
    art.innerHTML = '';
    art.style.backgroundImage = 'url("' + placeholderUrl(it.w) + '")';
    art.style.backgroundSize = 'cover';
    art.style.backgroundPosition = 'center';
    if (it.art) paintTile(art, it.art, it.w);
    else generatedArt(it, art);
    art.onclick = function () { if (!cur) return; if (cur.art) { speak(cur.w); return; } generatedArt(cur, art); };
    $('card').classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeCard() {
    stopSpeak();
    clearTimeout(practiceTimer); practiceTimer = null;
    if (cardToken) {
      cardToken.alive = false;
      if (cardToken.ac) { try { cardToken.ac.abort(); } catch (e) {} }
    }
    cardToken = null;
    var art = $('cardArt');
    if (art) { art.classList.remove('loading'); if (art._blobUrl) { try { URL.revokeObjectURL(art._blobUrl); } catch (e) {} art._blobUrl = null; } }
    var n = $('artNote'); if (n) n.classList.add('hidden');
    $('prac').classList.add('hidden');
    clearTimeout(micTimer);
    if (rec) { try { rec.abort(); } catch (e) {} rec = null; }
    $('card').classList.remove('open');
    document.body.style.overflow = '';
    cur = null;
    renderList();
  }

  /* ---------------- add / edit ---------------- */
  function fillCollections(sel) {
    sel.innerHTML = collections().map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join('');
  }
  function addWord() {
    var w = $('wInput').value.trim();
    if (!w) { toast('اكتبي الكلمة الأول'); return; }
    var existing = state.items.filter(function (x) { return x.w.toLowerCase() === w.toLowerCase(); })[0];
    if (existing) { toast('الكلمة دي موجودة عندك'); openCard(existing.id); return; }
    var btn = $('addBtn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>بجهّز الكارت…';
    var type = addType;
    var note = $('noteInput').value.trim();
    var col = $('colSelect').value || 'mine';
    var cats = $('catInput').value.split(/[,،]/).map(function (s) { return s.trim(); }).filter(Boolean);
    enrich(w).then(function (e) {
      var it = {
        id: uid(), w: w, type: type, pos: e.pos || '', ar: e.ar || '', def: e.def || '', ipa: e.ipa || '',
        guide: e.guide || '', ex: e.ex || [], col: e.col || [], syn: e.syn || [], scene: e.scene || '',
        art: e.art || null, note: note, collection: col, cats: cats,
        favorite: false, learned: false, added: Date.now(), seen: 0
      };
      if (!it.ar && !it.def) { it.pending = true; }
      state.items.push(it); save();
      $('wInput').value = ''; $('noteInput').value = ''; $('catInput').value = '';
      btn.disabled = false; btn.textContent = 'اعملي الكارت';
      showView('mine');
      renderList();
      openCard(it.id);
      if (it.pending) toast('مفيش نت دلوقتي. الكلمة اتخزنت وهتجهّز لوحدها أول ما النت يرجع.');
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'اعملي الكارت';
      toast('حصلت مشكلة. جرّبي تاني.');
    });
  }
  function openEdit() {
    if (!cur) return;
    var box = document.createElement('div');
    box.className = 'note';
    box.style.marginTop = '14px';
    box.innerHTML =
      '<label>الكلمة</label><input id="eW" type="text" dir="ltr" value="' + esc(cur.w) + '">' +
      '<label>الترجمة بالعربي</label><input id="eAr" type="text" value="' + esc(cur.ar || '') + '">' +
      '<label>التعريف بالإنجليزي</label><textarea id="eDef" dir="ltr">' + esc(cur.def || '') + '</textarea>' +
      '<label>ملاحظتك</label><textarea id="eNote">' + esc(cur.note || '') + '</textarea>' +
      '<label>المجموعة</label><select id="eCol"></select>' +
      '<label>تصنيفات (بفاصلة)</label><input id="eCat" type="text" value="' + esc((cur.cats || []).join('، ')) + '">' +
      '<div class="row" style="margin-top:14px"><button class="primary" id="eSave" type="button">حفظ</button><button class="ghost" id="eCancel" type="button">إلغاء</button></div>';
    var old = $('editBox');
    if (old) old.remove();
    box.id = 'editBox';
    $('cardMeta').parentNode.insertBefore(box, $('cardMeta'));
    fillCollections($('eCol'));
    $('eCol').value = cur.collection || 'mine';
    $('eCancel').onclick = function () { box.remove(); };
    $('eSave').onclick = function () {
      cur.w = $('eW').value.trim() || cur.w;
      cur.ar = $('eAr').value.trim();
      cur.def = $('eDef').value.trim();
      cur.note = $('eNote').value.trim();
      cur.collection = $('eCol').value;
      cur.cats = $('eCat').value.split(/[,،]/).map(function (s) { return s.trim(); }).filter(Boolean);
      save(); box.remove(); openCard(cur.id); toast('اتحفظ');
    };
  }
  function deleteCur() {
    if (!cur) return;
    if (!confirm('تحذفي «' + cur.w + '» من كلماتك؟')) return;
    state.items = state.items.filter(function (x) { return x.id !== cur.id; });
    save(); closeCard();
  }

  /* ---------------- collections ---------------- */
  function renderCols() {
    var box = $('colList');
    box.innerHTML = collections().map(function (c) {
      var n = state.items.filter(function (x) { return x.collection === c.id; }).length;
      return '<div class="colitem" data-id="' + esc(c.id) + '"><span class="cn">' + esc(c.name) + '</span><span class="cc">' + n + '</span>' +
        (c.id === 'mine' ? '' : '<button class="delbtn" type="button" data-del="' + esc(c.id) + '">حذف</button>') + '</div>';
    }).join('');
    Array.prototype.forEach.call(box.querySelectorAll('.colitem'), function (el) {
      el.onclick = function (ev) {
        if (ev.target.getAttribute('data-del')) return;
        filter.kind = 'col:' + el.getAttribute('data-id'); showView('mine'); renderFilters(); renderList();
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll('[data-del]'), function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        var id = b.getAttribute('data-del');
        if (!confirm('تحذفي المجموعة؟ الكلمات هتفضل في «قاموسي».')) return;
        state.items.forEach(function (x) { if (x.collection === id) x.collection = 'mine'; });
        state.collections = state.collections.filter(function (c) { return c.id !== id; });
        save(); renderCols(); renderFilters();
      };
    });
  }
  function newCollection() {
    var name = $('newCol').value.trim();
    if (!name) return;
    var id = 'c' + Date.now().toString(36);
    state.collections.push({ id: id, name: name });
    $('newCol').value = '';
    save(); renderCols(); fillCollections($('colSelect')); renderFilters();
    toast('اتضافت');
  }

  /* ---------------- views ---------------- */
  function showView(v) {
    view = v;
    ['mine', 'add', 'cols', 'maps', 'quiz', 'prog'].forEach(function (k) {
      $('view' + k.charAt(0).toUpperCase() + k.slice(1)).classList.toggle('hidden', k !== v);
    });
    $('tabMine').setAttribute('aria-selected', v === 'mine');
    $('tabAdd').setAttribute('aria-selected', v === 'add');
    $('tabCols').setAttribute('aria-selected', v === 'cols');
    $('tabMaps').setAttribute('aria-selected', v === 'maps');
    $('tabQuiz').setAttribute('aria-selected', v === 'quiz');
    $('tabProg').setAttribute('aria-selected', v === 'prog');
    $('fab').classList.toggle('hidden', v !== 'mine');
    if (v === 'cols') renderCols();
    if (v === 'maps') { fillCollections($('mapCol')); if (filter.kind.indexOf('col:') === 0) $('mapCol').value = filter.kind.slice(4); renderMaps(); }
    if (v === 'prog') renderProgress();
    if (v === 'add') { fillCollections($('colSelect')); setTimeout(function () { $('wInput').focus(); }, 120); }
    window.scrollTo(0, 0);
  }

  /* ---------------- mind maps ---------------- */
  var THEMES = [
    ['سفر', ['travel', 'trip', 'flight', 'airport', 'hotel', 'beach', 'route', 'cable car', 'mediterranean', 'luggage', 'road']],
    ['شغل وفلوس', ['work', 'job', 'deadline', 'meeting', 'salary', 'afford', 'refund', 'issue', 'submit', 'partner', 'make a living', 'price', 'money', 'income']],
    ['مشاعر', ['nervous', 'guilty', 'jealous', 'proud', 'embarrass', 'grateful', 'disappointed', 'ick', 'delulu', 'glorious', 'exhausted', 'feel']],
    ['دراسة ولغة', ['study', 'exam', 'scholar', 'plateau', 'improve', 'practice', 'focus', 'participate', 'learn', 'word']],
    ['ناس وعلاقات', ['friend', 'family', 'hypocrite', 'generous', 'rude', 'polite', 'selfish', 'trust', 'accuse', 'insist', 'apologise', 'admire', 'cherish']],
    ['بيت وأكل', ['oven', 'bakery', 'kettle', 'bread', 'food', 'kitchen', 'cook']],
    ['وقت', ['deadline', 'decade', 'temporary', 'eventually', 'gradually', 'reschedule', 'confirm', 'once in a blue moon']],
    ['طبيعة ومدينة', ['sea', 'mountain', 'grass', 'weather', 'road', 'route', 'city', 'village', 'touch grass']]
  ];
  function themeOf(it) {
    var hay = (it.w + ' ' + (it.ar || '') + ' ' + (it.def || '')).toLowerCase();
    for (var i = 0; i < THEMES.length; i++) {
      for (var k = 0; k < THEMES[i][1].length; k++) if (hay.indexOf(THEMES[i][1][k]) >= 0) return THEMES[i][0];
    }
    return '';
  }
  var MAP_COLORS = ['#f2ecfb', '#fdeef4', '#fdf6e3', '#eaf5f0', '#eef4fd', '#f7efe9', '#f0f7ea', '#fdeaea'];
  function renderMaps() {
    var box = $('mapBox');
    var colId = $('mapCol').value || 'mine';
    var items = state.items.filter(function (x) { return x.collection === colId; });
    if (!items.length) { box.innerHTML = '<div class="empty"><b>مفيش كلمات في المجموعة دي</b>ضيفي كلمات الأول.</div>'; return; }
    var groups = {};
    items.forEach(function (it) {
      var key = (it.cats && it.cats.length) ? it.cats[0] : (themeOf(it) || (it.pos === 'verb' ? 'أفعال' : it.pos === 'adjective' ? 'صفات' : it.pos === 'noun' ? 'أسماء' : 'تعبيرات وجمل'));
      (groups[key] = groups[key] || []).push(it);
    });
    var keys = Object.keys(groups).sort(function (a, b) { return groups[b].length - groups[a].length; });
    var html = '<div class="mapcenter">' + esc(colName(colId)) + '<small>' + items.length + ' كلمة · ' + keys.length + ' فرع</small></div>';
    keys.forEach(function (k, i) {
      var c = MAP_COLORS[i % MAP_COLORS.length];
      html += '<div class="branch" style="background:' + c + '"><h4>' + esc(k) + ' <span style="font-weight:400;font-size:12px;color:#6b6567">(' + groups[k].length + ')</span></h4><div class="bleaves">';
      groups[k].forEach(function (it) {
        html += '<button class="bleaf" type="button" data-id="' + esc(it.id) + '"><span class="bt" data-art="' + esc(it.id) + '"></span><b>' + esc(it.w) + '</b><span>' + esc(it.ar || '') + '</span></button>';
      });
      html += '</div></div>';
    });
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('.bleaf'), function (b) {
      b.onclick = function () { openCard(b.getAttribute('data-id')); };
      var th = b.querySelector('.bt');
      var it = state.items.filter(function (x) { return x.id === b.getAttribute('data-id'); })[0];
      if (!it) return;
      if (it.art) paintTile(th, it.art, it.w);
      else idbGet('gen:' + String(it.w).toLowerCase()).then(function (blob) {
        if (blob) paintBlob(th, blob); else th.style.backgroundImage = 'url("' + placeholderUrl(it.w) + '")';
      });
    });
  }

  /* ---------------- exercises ---------------- */
  var QMODES = [['pic2word', 'صورة ← كلمة'], ['word2pic', 'كلمة ← صورة'], ['word2ar', 'كلمة ← عربي'], ['word2def', 'كلمة ← معنى'], ['cloze', 'أكمل الجملة']];
  var quiz = { mode: 'pic2word', qs: [], i: 0, score: 0, hard: false, answered: false };
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function quizPool() {
    return state.items.filter(function (it) { return it.ar && (it.art || it.def); });
  }
  function distractorOptions(pool, item, n) {
    var same = pool.filter(function (x) { return x.id !== item.id && x.pos && x.pos === item.pos; });
    var rest = pool.filter(function (x) { return x.id !== item.id && x.pos !== item.pos; });
    return shuffle(same).concat(shuffle(rest)).slice(0, n);
  }
  function buildQuestions(mode, hardOnly) {
    var pool = quizPool();
    if (hardOnly) {
      var hard = pool.filter(function (x) { return x.difficult; });
      if (hard.length >= 4) pool = hard;
    }
    var picks = shuffle(pool).slice(0, 8);
    var qs = [];
    picks.forEach(function (it) {
      var m = mode;
      if (m === 'cloze') {
        var ex = (it.ex || []).filter(function (e) { return new RegExp('\\b' + it.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(e); })[0];
        if (!ex) m = 'word2ar';
        else return qs.push({ item: it, kind: 'cloze', sentence: ex });
      }
      if (m === 'pic2word' && !it.art) m = 'word2ar';
      if (m === 'word2pic' && !it.art) m = 'word2ar';
      if (m === 'word2def' && !it.def) m = 'word2ar';
      qs.push({ item: it, kind: m });
    });
    return qs;
  }
  function startQuiz(mode, hardOnly) {
    quiz.mode = mode || quiz.mode;
    quiz.hard = !!hardOnly;
    quiz.qs = buildQuestions(quiz.mode, quiz.hard);
    quiz.i = 0; quiz.score = 0; quiz.answered = false;
    if (!quiz.qs.length) { toast('محتاجة كلمات فيها صور أو معاني الأول'); return; }
    $('quizIntro').classList.add('hidden');
    $('quizDone').classList.add('hidden');
    $('quizBox').classList.remove('hidden');
    renderQuestion();
  }
  function renderQuestion() {
    var q = quiz.qs[quiz.i];
    if (!q) return finishQuiz();
    quiz.answered = false;
    $('qCount').textContent = (quiz.i + 1) + ' / ' + quiz.qs.length;
    $('qScore').textContent = '✅ ' + quiz.score;
    $('qFeed').classList.add('hidden');
    $('qNext').classList.add('hidden');
    var stem = $('qStem'), opts = $('qOpts');
    stem.innerHTML = ''; opts.innerHTML = '';
    var it = q.item;
    var opts4 = shuffle([it].concat(distractorOptions(quizPool(), it, 3)));
    var showPic = function (el, item) { if (item.art) { tileInto(el, item.art, item.w); return; } idbGet('gen:' + String(item.w).toLowerCase()).then(function (b) { if (b) paintBlob(el, b); else el.style.backgroundImage = 'url("' + placeholderUrl(item.w) + '")'; }); };
    if (q.kind === 'pic2word') {
      var pic = document.createElement('div'); pic.className = 'qimg'; showPic(pic, it); stem.appendChild(pic);
      var hint = document.createElement('div'); hint.style.cssText = 'margin-top:10px;font-size:15px;color:#585254'; hint.textContent = 'الكلمة اللي في الصورة؟'; stem.appendChild(hint);
      opts4.forEach(function (o) { var b = document.createElement('button'); b.className = 'opt'; b.type = 'button'; b.textContent = o.w; b.onclick = function () { answer(b, o, it); }; opts.appendChild(b); });
    } else if (q.kind === 'word2pic') {
      var w = document.createElement('div'); w.innerHTML = '<span class="big">' + esc(it.w) + '</span>'; stem.appendChild(w);
      opts4.forEach(function (o) {
        var b = document.createElement('button'); b.className = 'opt pic'; b.type = 'button'; showPic(b, o);
        b.onclick = function () { answer(b, o, it); }; opts.appendChild(b);
      });
    } else if (q.kind === 'cloze') {
      var blank = String(q.sentence).replace(new RegExp(it.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '_____');
      stem.innerHTML = '<div style="direction:ltr;text-align:left;font-size:17px;line-height:1.6">' + esc(blank) + '</div>';
      opts4.forEach(function (o) { var b = document.createElement('button'); b.className = 'opt'; b.type = 'button'; b.textContent = o.w; b.onclick = function () { answer(b, o, it); }; opts.appendChild(b); });
    } else {
      var stemTxt = document.createElement('div'); stemTxt.innerHTML = '<span class="big">' + esc(it.w) + '</span>';
      stem.appendChild(stemTxt);
      opts4.forEach(function (o) {
        var b = document.createElement('button'); b.className = 'opt'; b.type = 'button';
        b.textContent = q.kind === 'word2ar' ? o.ar : (o.def || o.ar);
        b.style.direction = q.kind === 'word2ar' ? 'rtl' : 'ltr';
        b.style.fontSize = '15px';
        b.onclick = function () { answer(b, o, it); }; opts.appendChild(b);
      });
    }
  }
  function answer(btn, chosen, it) {
    if (quiz.answered) return;
    quiz.answered = true;
    var ok = chosen.id === it.id;
    Array.prototype.forEach.call($('qOpts').querySelectorAll('.opt'), function (b) {
      b.disabled = true;
      if (b.textContent === it.w || b.textContent === it.ar || b.textContent === (it.def || '')) b.classList.add('correct');
    });
    if (ok) { quiz.score++; btn.classList.add('correct'); }
    else btn.classList.add('wrong');
    markAnswer(it, ok);
    var f = $('qFeed');
    f.className = 'qfeed ' + (ok ? 'ok' : 'no');
    f.innerHTML = (ok ? '✅ صح' : '❌ الصح: ' + esc(it.w)) + '<br>' + esc(it.ar || '') + (it.ex && it.ex[0] ? '<br><span style="direction:ltr;display:block;text-align:left;margin-top:6px">' + esc(it.ex[0]) + '</span>' : '');
    f.classList.remove('hidden');
    $('qScore').textContent = '✅ ' + quiz.score;
    var nb = $('qNext');
    nb.classList.remove('hidden');
    nb.textContent = (quiz.i + 1 >= quiz.qs.length) ? 'النتيجة' : 'اللي بعده';
    nb.onclick = function () { quiz.i++; if (quiz.i >= quiz.qs.length) finishQuiz(); else renderQuestion(); };
    speak(it.w, 0.95);
  }
  function finishQuiz() {
    $('quizBox').classList.add('hidden');
    $('quizDone').classList.remove('hidden');
    var n = quiz.qs.length || 1;
    var pct = Math.round(quiz.score * 100 / n);
    $('quizResult').innerHTML = '<b>خلصت الجولة: ' + quiz.score + ' من ' + n + '</b><br>' + (pct >= 80 ? 'ممتاز! الكلمات دي بقت معاكي.' : pct >= 50 ? 'كويس. اللي غلطتي فيه رجع لقائمة الصعب.' : 'محصلش مشكلة، هنعيدهم تاني مع بعض.');
  }

  /* ---------------- revision + progress ---------------- */
  var INTERVALS = [1, 3, 7, 21, 60, 120];
  function dayKey(t) { var d = new Date(t); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function logAnswer(ok) {
    state.log = state.log || {};
    var k = dayKey(Date.now());
    state.log[k] = state.log[k] || { r: 0, w: 0 };
    if (ok) state.log[k].r++; else state.log[k].w++;
  }
  function markAnswer(it, ok) {
    it.qRight = (it.qRight || 0) + (ok ? 1 : 0);
    it.qWrong = (it.qWrong || 0) + (ok ? 0 : 1);
    if (ok) {
      it.stage = Math.min((it.stage || 0) + 1, INTERVALS.length);
      it.due = Date.now() + INTERVALS[Math.min(it.stage - 1, INTERVALS.length - 1)] * 86400000;
      if (it.stage >= 3) it.learned = true;
    } else {
      it.stage = 0;
      it.due = Date.now() + 10 * 60000;
      it.difficult = true;
      it.learned = false;
    }
    logAnswer(ok);
    save();
  }
  function dueItems() {
    var now = Date.now();
    return state.items.filter(function (it) { return !it.due || it.due <= now; });
  }
  function renderProgress() {
    var total = state.items.length;
    var learned = state.items.filter(function (x) { return x.learned; }).length;
    var hard = state.items.filter(function (x) { return x.difficult; }).length;
    var due = dueItems().length;
    var r = 0, w = 0;
    state.items.forEach(function (x) { r += x.qRight || 0; w += x.qWrong || 0; });
    var acc = (r + w) ? Math.round(r * 100 / (r + w)) : 0;
    var days = Object.keys(state.log || {}).sort().slice(-7);
    var maxv = 1;
    days.forEach(function (d) { var v = state.log[d].r + state.log[d].w; if (v > maxv) maxv = v; });
    var bars = days.map(function (d) {
      var v = state.log[d].r + state.log[d].w;
      return '<i class="' + (v ? 'on' : '') + '" style="height:' + Math.max(6, Math.round(v * 60 / maxv)) + 'px" title="' + d + '"></i>';
    }).join('');
    $('progBox').innerHTML =
      '<div class="statgrid">' +
      '<div class="stat"><b>' + total + '</b><span>كلمة عندك</span></div>' +
      '<div class="stat"><b>' + learned + '</b><span>اتعلمتها</span></div>' +
      '<div class="stat"><b>' + due + '</b><span>مستنية مراجعة</span></div>' +
      '<div class="stat"><b>' + acc + '%</b><span>نسبة الإجابات الصح</span></div>' +
      '<div class="stat"><b>' + hard + '</b><span>كلمات صعبة</span></div>' +
      '<div class="stat"><b>' + (r + w) + '</b><span>إجابة في التمارين</span></div>' +
      '</div>' +
      '<div class="sec" style="border-top:1px solid var(--hair);padding-top:12px"><h3 style="font-size:14px;color:#585254;margin:0 0 4px">آخر ٧ أيام</h3><div class="bars">' + bars + '</div></div>';
  }
  function reviewDue() {
    var pool = dueItems().filter(function (it) { return it.ar; });
    if (pool.length < 4) { toast('مفيش كلمات مستنية مراجعة دلوقتي. اعملي جولة من «تمارين».'); return; }
    quiz.mode = 'word2ar';
    quiz.hard = false;
    quiz.qs = shuffle(pool).slice(0, 8).map(function (it) { return { item: it, kind: (it.art ? 'pic2word' : 'word2ar') }; });
    quiz.i = 0; quiz.score = 0; quiz.answered = false;
    $('quizIntro').classList.add('hidden');
    $('quizDone').classList.add('hidden');
    $('quizBox').classList.remove('hidden');
    showView('quiz');
    renderQuestion();
  }
  function drainInbox() {
    var q = [];
    try { q = JSON.parse(localStorage.getItem('sf.vocab.inbox') || '[]'); } catch (e) { q = []; }
    if (!q.length) return;
    localStorage.removeItem('sf.vocab.inbox');
    var added = 0;
    q.forEach(function (x) {
      var w = String(x.w || '').trim();
      if (!w) return;
      if (state.items.some(function (it) { return it.w.toLowerCase() === w.toLowerCase(); })) return;
      state.items.push({
        id: uid(), w: w, type: w.indexOf(' ') > 0 ? 'phrase' : 'word', pos: '', ar: '', def: '', ipa: '', guide: '',
        ex: [], col: [], syn: [], scene: '', art: null, note: x.note || '', collection: 'mine', cats: [],
        favorite: false, learned: false, added: Date.now(), seen: 0
      });
      added++;
      enrich(w).then(function (e) {
        var it = state.items.filter(function (z) { return z.w.toLowerCase() === w.toLowerCase(); })[0];
        if (!it) return;
        it.ar = e.ar || it.ar; it.def = e.def || it.def; it.pos = e.pos || it.pos;
        it.ipa = e.ipa || it.ipa; it.guide = e.guide || it.guide; it.ex = e.ex || []; it.syn = e.syn || [];
        it.scene = e.scene || ''; it.art = e.art || null;
        save(); renderList();
      });
    });
    if (added) { save(); toast('وصلتلك ' + added + ' كلمة من التمرين، بجهّز كروتها'); }
  }

  /* ---------------- wire up ---------------- */
  function wire() {
    $('tabMine').onclick = function () { showView('mine'); };
    $('tabAdd').onclick = function () { showView('add'); };
    $('tabCols').onclick = function () { showView('cols'); };
    $('tabMaps').onclick = function () { showView('maps'); };
    $('tabQuiz').onclick = function () { showView('quiz'); };
    $('tabProg').onclick = function () { showView('prog'); };
    $('progReview').onclick = reviewDue;
    $('mapCol').onchange = renderMaps;
    $('mapBuild').onclick = renderMaps;
    $('quizModes').innerHTML = QMODES.map(function (m) { return '<button class="chip-btn" type="button" data-mode="' + m[0] + '" aria-current="' + (m[0] === quiz.mode) + '">' + m[1] + '</button>'; }).join('');
    Array.prototype.forEach.call($('quizModes').querySelectorAll('button'), function (b) {
      b.onclick = function () {
        quiz.mode = b.getAttribute('data-mode');
        Array.prototype.forEach.call($('quizModes').querySelectorAll('button'), function (x) { x.setAttribute('aria-current', x === b); });
      };
    });
    $('quizStart').onclick = function () { startQuiz(quiz.mode, false); };
    $('quizAgain').onclick = function () { startQuiz(quiz.mode, false); };
    $('quizHard').onclick = function () { startQuiz(quiz.mode, true); };
    $('fab').onclick = function () { showView('add'); };
    $('q').oninput = function () { filter.q = $('q').value; renderList(); };
    $('addBtn').onclick = addWord;
    $('newColBtn').onclick = newCollection;
    Array.prototype.forEach.call($('typeRow').querySelectorAll('button'), function (b) {
      b.onclick = function () {
        addType = b.getAttribute('data-type');
        Array.prototype.forEach.call($('typeRow').querySelectorAll('button'), function (x) { x.setAttribute('aria-current', x === b); });
        $('addHint').classList.toggle('hidden', addType === 'note');
      };
    });
    $('cardClose').onclick = closeCard;
    $('cardDel').onclick = deleteCur;
    $('cardEdit').onclick = openEdit;
    $('actEditNote').onclick = openEdit;
    $('cardFlip').onclick = function () {
      var d = $('cardDetails');
      var hidden = d.classList.toggle('hidden');
      $('cardFlip').textContent = hidden ? 'ورّي التفاصيل' : 'اقلب الكارت';
    };
    $('actListen').onclick = function () { if (cur) speak(cur.w, 0.95); };
    $('actRepeat').onclick = function () { if (cur) speak(cur.w, 0.65); };
    $('actPractice').onclick = function () {
      if (!cur) return;
      openPractice();
      var line = (cur.ex && cur.ex[0]) ? cur.ex[0] : cur.w;
      clearTimeout(practiceTimer);
      practiceTimer = setTimeout(function () { if (cur) speak(line, 0.85); }, 1800);
    };
    $('pracMic').onclick = startMic;
    $('pracCheck').onclick = function () { judgeWord($('pracInput').value, 'typed'); };
    $('pracInput').onkeydown = function (e) { if (e.key === 'Enter') judgeWord($('pracInput').value, 'typed'); };
    $('ownCheck').onclick = ownCheck;
    $('repPlay').onclick = repSay;
    $('repRec').onclick = startRep;
    window.addEventListener('online', flushOwn);
    document.addEventListener('visibilitychange', function () { if (document.hidden) stopSpeak(); });
    $('actFav').onclick = function () { if (!cur) return; cur.favorite = !cur.favorite; save(); $('actFav').setAttribute('aria-pressed', cur.favorite ? 'true' : 'false'); };
    $('actLearned').onclick = function () { if (!cur) return; cur.learned = !cur.learned; save(); $('actLearned').setAttribute('aria-pressed', cur.learned ? 'true' : 'false'); toast(cur.learned ? 'تمام! اتعلمتها' : 'رجعت لقائمة اللي بتتعلميها'); };
  }

  /* ---------------- offline queue ---------------- */
  function processPending() {
    var pend = state.items.filter(function (it) { return it.pending; });
    if (!pend.length) return;
    if (navigator.onLine === false) return;
    var done = 0;
    pend.forEach(function (it) {
      enrich(it.w).then(function (e) {
        if (!e || (!e.ar && !e.def)) return;
        it.ar = e.ar || it.ar; it.def = e.def || it.def; it.pos = e.pos || it.pos;
        it.ipa = e.ipa || it.ipa; it.guide = e.guide || it.guide;
        it.ex = (e.ex && e.ex.length) ? e.ex : it.ex; it.syn = (e.syn && e.syn.length) ? e.syn : it.syn;
        it.scene = e.scene || it.scene; it.art = e.art || it.art;
        it.pending = false;
        done++;
        save(); renderList();
      }).catch(function () {});
    });
    setTimeout(function () {
      if (done) toast('الكلمات اللي ضفتيها من غير نت جهزت نفسها');
    }, 2500);
  }
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      if (reg && reg.update) reg.update();
    }).catch(function () {});
  }

  /* ---------------- boot ---------------- */
  function boot() {
    registerSW();
    window.addEventListener('online', function () { processPending(); });
    state = loadState();
    var fresh = !state;
    if (!state) state = { v: 2, items: [], collections: [{ id: 'mine', name: 'قاموسي' }], seeded: false };
    wire();
    renderFilters();
    renderList();
    if (!fresh) { drainInbox(); setTimeout(processPending, 1500); }
    setTimeout(flushOwn, 3000);
    if (fresh || !state.seeded) {
      seed().then(function (ok) {
        if (ok) { renderFilters(); renderList(); }
        drainInbox();
      });
    }
  }
  window.__vocabTest = { score: wordScore, rep: function (t) { repScore(t); }, sentence: repSentence };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
