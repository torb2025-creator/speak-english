(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var LS = 'sf.vocab.v2';
  var ART_COLS = 6, ART_ROWS = 6;
  var STYLE = 'Educational cartoon illustration for an English vocabulary flashcard. Cute friendly cartoon characters, soft pastel colours (lavender, pink, yellow, mint), simple clean uncluttered background, flat modern vector style, thick soft outlines, warm friendly mood, square composition, one clear scene, no text, no letters, no words. Scene: ';
  var BUNDLED = {};      // lower word -> seed entry
  var state = null;
  var cur = null;        // item open in the card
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
  function timeoutFetch(url, ms, opts) {
    var c = new AbortController();
    var t = setTimeout(function () { c.abort(); }, ms);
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
  function speak(text, rate) {
    if (!text) return;
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US'; u.rate = rate || 0.95; u.pitch = 1;
      if (!voice) voice = pickVoice();
      if (voice) u.voice = voice;
      speechSynthesis.speak(u);
    } catch (e) { toast('الصوت مش شغال على المتصفح ده'); }
  }
  function stopSpeak() { try { speechSynthesis.cancel(); } catch (e) {} }

  /* ---------------- enrichment: bundled + live ---------------- */
  function findBundled(word) {
    var k = String(word || '').trim().toLowerCase();
    if (BUNDLED[k]) return BUNDLED[k];
    // try a simple singular/plural and "to X" clean-up
    var alt = k.replace(/^to\s+/, '').replace(/ies$/, 'y').replace(/s$/, '');
    if (BUNDLED[alt]) return BUNDLED[alt];
    return null;
  }
  function arTrans(word) {
    var q = encodeURIComponent(word);
    return getJSON('https://api.mymemory.translated.net/get?q=' + q + '&langpair=en|ar&de=rana@example.com', 9000)
      .then(function (j) {
        var t = j && j.responseData && j.responseData.translatedText;
        if (t && !/^MYMEMORY WARNING/i.test(t)) return cleanAr(t);
        return getJSON('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=ar&dt=t&q=' + q, 9000)
          .then(function (g) { return g && g[0] ? g[0].map(function (x) { return x[0]; }).join('') : ''; });
      })
      .catch(function () { return ''; });
  }
  function cleanAr(t) { return String(t).replace(/\s*,\s*/g, '، ').trim(); }

  function dictApi(word) {
    return getJSON('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word), 8000).then(function (j) {
      if (!j || !j[0]) return null;
      var e = j[0], out = { ipa: '', pos: '', def: '', ex: [], syn: [] };
      if (e.phonetic) out.ipa = e.phonetic;
      (e.phonetics || []).forEach(function (p) { if (!out.ipa && p.text) out.ipa = p.text; });
      var m = (e.meanings || [])[0];
      if (m) {
        out.pos = m.partOfSpeech || '';
        var d = (m.definitions || [])[0];
        if (d) {
          out.def = d.definition || '';
          if (d.example) out.ex.push(d.example);
        }
        (m.definitions || []).forEach(function (dd) { if (dd.example && out.ex.length < 2) out.ex.push(dd.example); });
        out.syn = (m.synonyms || []).slice(0, 5);
      }
      return out;
    });
  }
  function wiktionary(word) {
    return getJSON('https://en.wiktionary.org/api/rest_v1/page/definition/' + encodeURIComponent(word), 8000).then(function (j) {
      if (!j || !j.en || !j.en[0]) return null;
      var out = { pos: '', def: '', ex: [], syn: [] };
      var block = j.en[0];
      out.pos = block.partOfSpeech || '';
      var d = (block.definitions || [])[0];
      if (d) {
        out.def = String(d.definition || '').replace(/<[^>]+>/g, '').trim();
        (d.parsedExamples || []).slice(0, 2).forEach(function (p) { if (p.example) out.ex.push(String(p.example).replace(/<[^>]+>/g, '').trim()); });
      }
      return out;
    });
  }
  function datamuse(word) {
    return Promise.all([
      getJSON('https://api.datamuse.com/words?sp=' + encodeURIComponent(word) + '&md=drp&max=1', 8000),
      getJSON('https://api.datamuse.com/words?rel_syn=' + encodeURIComponent(word) + '&max=6', 8000),
      getJSON('https://api.datamuse.com/words?rel_bgb=' + encodeURIComponent(word) + '&max=12', 8000),
      getJSON('https://api.datamuse.com/words?rel_bga=' + encodeURIComponent(word) + '&max=12', 8000)
    ]).then(function (r) {
      var out = { def: '', pos: '', pron: '', syn: [], col: [] };
      var first = r[0] && r[0][0];
      if (first) {
        (first.defs || []).forEach(function (d) {
          var p = d.split('\t');
          if (p[0] === 'n' || p[0] === 'v' || p[0] === 'adj' || p[0] === 'adv') {
            if (!out.pos) out.pos = ({ n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb' })[p[0]];
            if (!out.def && p[1]) out.def = p[1];
          }
        });
        (first.tags || []).forEach(function (t) { if (t.indexOf('pron:') === 0 && !out.pron) out.pron = t.slice(5); });
      }
      out.syn = (r[1] || []).map(function (x) { return x.word; }).slice(0, 5);
      var stop = { the: 1, a: 1, an: 1, of: 1, to: 1, in: 1, on: 1, and: 1, or: 1, is: 1, it: 1, his: 1, her: 1, their: 1, this: 1, that: 1, for: 1, with: 1, as: 1, at: 1, by: 1, be: 1, was: 1, are: 1, you: 1, i: 1, he: 1, she: 1, they: 1, we: 1, my: 1, your: 1 };
      var after = (r[2] || []).filter(function (x) { return !stop[x.word] && x.word.indexOf(' ') < 0; }).slice(0, 3).map(function (x) { return word + ' ' + x.word; });
      var before = (r[3] || []).filter(function (x) { return !stop[x.word] && x.word.indexOf(' ') < 0; }).slice(0, 3).map(function (x) { return x.word + ' ' + word; });
      out.col = before.concat(after).slice(0, 5);
      return out;
    });
  }
  var IPA = [['tʃ', 'ch'], ['dʒ', 'j'], ['ʃ', 'sh'], ['ʒ', 'zh'], ['θ', 'th'], ['ð', 'th'], ['ŋ', 'ng'], ['aɪ', 'y'], ['aʊ', 'ow'], ['eɪ', 'ay'], ['ɔɪ', 'oy'], ['oʊ', 'oh'], ['iː', 'ee'], ['uː', 'oo'], ['ɑː', 'ah'], ['ɔː', 'aw'], ['ɜːr', 'ur'], ['ɜː', 'ur'], ['ər', 'er'], ['ɪr', 'eer'], ['ʊr', 'oor'], ['æ', 'a'], ['ə', 'uh'], ['ɪ', 'i'], ['ʊ', 'u'], ['ʌ', 'u'], ['ɛ', 'e'], ['ɒ', 'o'], ['ɔ', 'aw'], ['ɑ', 'ah'], ['i', 'ee'], ['u', 'oo'], ['e', 'e'], ['o', 'oh'], ['a', 'a'], ['b', 'b'], ['d', 'd'], ['f', 'f'], ['g', 'g'], ['h', 'h'], ['j', 'y'], ['k', 'k'], ['l', 'l'], ['m', 'm'], ['n', 'n'], ['p', 'p'], ['r', 'r'], ['s', 's'], ['t', 't'], ['v', 'v'], ['w', 'w'], ['z', 'z']];
  function guideFromIpa(ipa) {
    if (!ipa) return '';
    var s = String(ipa).replace(/[\/\[\]]/g, '');
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var two = s.substr(i, 2), three = s.substr(i, 3);
      var hit = null;
      IPA.forEach(function (p) { if (!hit && p[0] === three) hit = { k: 3, v: p[1] }; });
      if (!hit) IPA.forEach(function (p) { if (!hit && p[0] === two) hit = { k: 2, v: p[1] }; });
      if (!hit) IPA.forEach(function (p) { if (!hit && p[0] === s.charAt(i)) hit = { k: 1, v: p[1] }; });
      if (hit) { out += hit.v; i += hit.k - 1; }
      else if (/[ˈˌ.\-]/.test(s.charAt(i))) { out += '-'; }
    }
    out = out.replace(/-+/g, '-').replace(/^-|-$/g, '');
    return out ? out.toUpperCase() : '';
  }

  function enrich(word) {
    var b = findBundled(word);
    if (b) return Promise.resolve(Object.assign({}, b, { w: word }));
    var out = { w: word, pos: '', ar: '', def: '', ipa: '', guide: '', ex: [], col: [], syn: [], scene: '', live: true };
    return Promise.all([arTrans(word), dictApi(word), wiktionary(word), datamuse(word)]).then(function (r) {
      var ar = r[0] || '', d = r[1] || {}, w = r[2] || {}, dm = r[3] || {};
      out.ar = ar;
      out.ipa = d.ipa || '';
      out.pos = d.pos || w.pos || dm.pos || '';
      out.def = d.def || w.def || dm.def || '';
      out.ex = (d.ex && d.ex.length ? d.ex : (w.ex || [])).slice(0, 2);
      out.syn = (d.syn && d.syn.length ? d.syn : (dm.syn || [])).slice(0, 5);
      out.col = dm.col || [];
      out.guide = guideFromIpa(out.ipa) || (dm.pron ? dm.pron.replace(/[0-9]/g, '').toLowerCase() : '');
      out.scene = 'a simple scene that shows the meaning of "' + word + '"' + (out.def ? ': ' + out.def : '');
      for (var i = 0; i < out.syn.length; i++) {
        var cand = findBundled(out.syn[i]);
        if (cand && cand.art) { out.art = cand.art; out.scene = cand.scene || out.scene; break; }
      }
      return out;
    });
  }

  /* ---------------- pictures ---------------- */
  function sheetUrl(n) {
    if (sheetCache[n]) return sheetCache[n];
    sheetCache[n] = (function () {
      var key = 'sheet:' + n;
      return idbGet(key).then(function (blob) {
        if (blob) return URL.createObjectURL(blob);
        return timeoutFetch('s' + n + '.webp', 25000).then(function (r) {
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
    sheetUrl(art[0]).then(function (url) {
      if (!url) return;
      var i = art[1], col = i % ART_COLS, row = Math.floor(i / ART_COLS);
      el.style.backgroundImage = 'url("' + url + '")';
      el.style.backgroundSize = (ART_COLS * 100) + '% ' + (ART_ROWS * 100) + '%';
      el.style.backgroundPosition = (col * 100 / (ART_COLS - 1)) + '% ' + (row * 100 / (ART_ROWS - 1)) + '%';
    });
  }
  function paintBlob(el, b) {
    el.style.backgroundImage = 'url("' + URL.createObjectURL(b) + '")';
    el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center';
  }
  function generatedArt(item, el) {
    var key = 'gen:' + String(item.w).toLowerCase();
    var note = $('artNote');
    function say(msg) { if (note) { note.textContent = msg; note.classList.remove('hidden'); } }
    function hideNote() { if (note) note.classList.add('hidden'); }
    idbGet(key).then(function (blob) {
      if (blob) { paintBlob(el, blob); hideNote(); return; }
      var scene = item.scene || ('a simple scene that shows the meaning of "' + item.w + '"' + (item.def ? ': ' + item.def : ''));
      var url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(STYLE + scene) + '?width=384&height=384&nologo=true&seed=' + hash(String(item.w));
      el.classList.add('loading');
      say('بترسم الصورة…');
      (function attempt(n) {
        timeoutFetch(url, 35000).then(function (r) {
          if (r.status === 402 || r.status === 429) {
            return r.text().then(function (t) {
              var m = /Retry after (\d+)s/.exec(t);
              var wait = m ? Math.min(parseInt(m[1], 10), 60) : 25;
              if (n < 3) {
                say('الصورة هتظهر لوحدها كمان ' + (wait + 1) + ' ثانية… سيبي الكارت مفتوح');
                setTimeout(function () { attempt(n + 1); }, (wait + 1) * 1000);
              } else {
                say('الخدمة المجانية مشغولة دلوقتي. اقفلي الكارت وافتحيه تاني بعد شوية.');
              }
              throw new Error('limit');
            });
          }
          if (!r.ok) throw new Error('gen');
          return r.blob();
        }).then(function (b) {
          return idbPut(key, b).then(function () { paintBlob(el, b); hideNote(); });
        }).catch(function () {
          if (!note || note.classList.contains('hidden')) say('مفيش صورة للكلمة دي دلوقتي. جرّبي تاني بعدين.');
        }).then(function () { el.classList.remove('loading'); });
      })(0);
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

  /* ---------------- card ---------------- */
  function openCard(id) {
    var it = state.items.filter(function (x) { return x.id === id; })[0];
    if (!it) return;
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
    if (it.art) paintTile(art, it.art, it.w);
    else generatedArt(it, art);
    art.onclick = function () { if (!cur) return; if (cur.art) { speak(cur.w); return; } generatedArt(cur, art); };
    $('card').classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeCard() {
    stopSpeak();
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
      state.items.push(it); save();
      $('wInput').value = ''; $('noteInput').value = ''; $('catInput').value = '';
      btn.disabled = false; btn.textContent = 'اعملي الكارت';
      showView('mine');
      renderList();
      openCard(it.id);
      if (!it.ar && !it.def) toast('مش لاقية بيانات للكلمة دي. اكتبي الترجمة بنفسك من «تعديل».');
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
    ['mine', 'add', 'cols'].forEach(function (k) {
      $('view' + k.charAt(0).toUpperCase() + k.slice(1)).classList.toggle('hidden', k !== v);
    });
    $('tabMine').setAttribute('aria-selected', v === 'mine');
    $('tabAdd').setAttribute('aria-selected', v === 'add');
    $('tabCols').setAttribute('aria-selected', v === 'cols');
    $('fab').classList.toggle('hidden', v !== 'mine');
    if (v === 'cols') renderCols();
    if (v === 'add') { fillCollections($('colSelect')); setTimeout(function () { $('wInput').focus(); }, 120); }
    window.scrollTo(0, 0);
  }

  /* ---------------- wire up ---------------- */
  function wire() {
    $('tabMine').onclick = function () { showView('mine'); };
    $('tabAdd').onclick = function () { showView('add'); };
    $('tabCols').onclick = function () { showView('cols'); };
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
      speak(cur.w, 0.9);
      var line = (cur.ex && cur.ex[0]) ? cur.ex[0] : cur.w;
      setTimeout(function () { speak(line, 0.85); }, 1600);
      toast('قوليها بصوتك بعد الصوت');
    };
    $('actFav').onclick = function () { if (!cur) return; cur.favorite = !cur.favorite; save(); $('actFav').setAttribute('aria-pressed', cur.favorite ? 'true' : 'false'); };
    $('actLearned').onclick = function () { if (!cur) return; cur.learned = !cur.learned; save(); $('actLearned').setAttribute('aria-pressed', cur.learned ? 'true' : 'false'); toast(cur.learned ? 'تمام! اتعلمتها' : 'رجعت لقائمة اللي بتتعلميها'); };
  }

  /* ---------------- boot ---------------- */
  function boot() {
    state = loadState();
    var fresh = !state;
    if (!state) state = { v: 2, items: [], collections: [{ id: 'mine', name: 'قاموسي' }], seeded: false };
    wire();
    renderFilters();
    renderList();
    if (fresh || !state.seeded) {
      seed().then(function (ok) {
        if (ok) { renderFilters(); renderList(); }
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
