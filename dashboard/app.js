/* Token Radar, the page. It reads window.RADAR (one object per protocol, written by main.ts from the sealed
   snapshot) and window.RADAR_FIT (the two fits' numbers, in model.js) and draws three views from the address:

     index.html                 the board: every protocol that records no token and may launch one, ranked
     ?view=detail&slug=<slug>   one protocol: its implied value split into its terms, a chart, its farm plan
     ?category=&chain=&q=       the board filtered (lane=watchlist|early|trades|offlist, sort= and dir= a column)
     ?view=method               the fits in full

   The model in one breath: implied value = value if launched x launch odds. The value is a least-squares
   fit of log market cap on log TVL and category over the snapshot's tokens; the odds are a proportional-
   hazards fit over every dated protocol by TVL, a week's growth and the days run with no token, read for
   the next 365 days. main.ts computes every number; this file only draws them.

   How main.ts fits them (lib/model.ts and lib/stats.ts, the Node standard library alone): the value by
   ordinary least squares through the normal equations (Gauss-Jordan with pivoting, standard errors from
   the inverse); the odds by iteratively reweighted least squares on the complementary log-log link, each
   protocol's days tracked as its offset, the log-logistic baseline's scale and shape picked from a grid by
   the likelihood. No protocol is named in the code and no coefficient is typed by hand: model.js carries
   the numbers of this build. */
(function () {
  'use strict';

  var D = window.RADAR;
  var F = window.RADAR_FIT;
  var app = document.getElementById('app');
  var MINUS = '−';
  var DASH = '—';
  var LANES = { board: ['watchlist', 'early'], watchlist: ['watchlist'], early: ['early'], trades: ['trades'], offlist: ['offlist'] };
  var KIND = { board: 'launch', watchlist: 'launch', early: 'launch', trades: 'trades', offlist: 'offlist' };
  var TAG = { watchlist: ['wl', 'Watchlist'], early: ['ea', 'Early'], trades: ['tr', 'Token trades'], offlist: ['off', 'Off the list'] };

  var rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });
  var ranked = rows.filter(function (r) { return r.rank !== null; }).sort(function (a, b) { return a.rank - b.rank; });
  var MAX_IMPLIED = ranked.length ? ranked[0].implied : 1;
  var WITH_CAP = rows.filter(function (o) { return o.mcap_usd !== null && o.mcap_usd > 0; });
  var PRE = rows.filter(function (o) { return o.lane !== 'trades'; });

  // ---------------------------------------------------------------- figures as they are read

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function group(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  /** A dollar size: billions and millions to two and one decimal, larger thousands as K, the rest exact. */
  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e4) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + group(n);
  }
  /** A round power of ten, as an axis prints it. */
  function tick(n) { return n >= 1e9 ? '$' + n / 1e9 + 'B' : n >= 1e6 ? '$' + n / 1e6 + 'M' : '$' + n / 1e3 + 'K'; }
  /** An exact dollar amount: a fee, a deposit. */
  function cash(n) { return n > 0 && n < 1 ? Math.max(1, Math.round(n * 100)) + '¢' : '$' + group(n); }
  function pct(x, d) { return (x * 100).toFixed(d) + '%'; }
  function signed(n, d) { return (n >= 0 ? '+' : MINUS) + Math.abs(n).toFixed(d); }
  function times(n, d) { return '×' + (n >= 100 ? group(n) : n.toFixed(d)); }
  function chg(x) {
    if (x === null || x === undefined) return '<span class="muted">' + DASH + '</span>';
    return '<span class="' + (x >= 0 ? 'up' : 'down') + '">' + signed(x, Math.abs(x) < 0.1 ? 2 : 1) + '%</span>';
  }
  function age(days) {
    if (days === null || days === undefined) return '<span class="muted">not dated</span>';
    if (days < 365) return days + 'd';
    var y = Math.floor(days / 365);
    var m = Math.round((days - y * 365) / 30.4);
    if (m === 12) { y++; m = 0; }
    return y + 'y' + (m ? ' ' + m + 'm' : '');
  }
  function dur(min) { var h = Math.floor(min / 60), m = min % 60; return h ? h + 'h' + (m ? ' ' + m + 'm' : '') : m + 'm'; }
  /** Seven-day growth as both fits read it: unreported is 0, clipped to a band. */
  function growth(r) { return Math.min(100, Math.max(-50, r.change_7d === null ? 0 : r.change_7d)); }
  function tag(lane) { return '<i class="tag ' + TAG[lane][0] + '">' + TAG[lane][1] + '</i>'; }
  /** The chains a protocol lists, the longest prefix that fits `max` characters, then how many more there are. */
  function chains(r, max) {
    max = max || 28;
    var out = '';
    for (var i = 0; i < r.chains.length; i++) {
      var next = out ? out + ', ' + r.chains[i] : r.chains[i];
      if (next.length > max && out) return out + ' +' + (r.chains.length - i);
      out = next;
    }
    return out;
  }
  /** The category effect a protocol carries in a fit: 0 for the reference, its own, or the shared one. */
  function effect(model, category) {
    if (category === model.reference) return 0;
    for (var i = 0; i < model.effects.length; i++) if (model.effects[i].category === category) return model.effects[i].effect;
    return model.shared.effect;
  }
  function catNote(category) {
    if (category === null) return 'no category: the shared effect';
    if (category === F.value.reference) return 'the reference category';
    for (var i = 0; i < F.value.effects.length; i++) if (F.value.effects[i].category === category) return 'its own effect';
    return 'shared effect, ' + F.value.shared_categories.length + ' small categories';
  }
  function peersOf(r) { return PRE.filter(function (o) { return o.category === r.category && o.slug !== r.slug; }).length; }

  // ---------------------------------------------------------------- the address is the state

  function qs() { return new URLSearchParams(location.search); }
  function boardParams(lane, category, chain, q, sort, dir) {
    return { view: 'board', lane: lane, category: category, chain: chain, q: q, sort: sort, dir: dir };
  }
  /** A page address from a state: the board's defaults (view board, lane board) are left out. */
  function url(params) {
    var q = new URLSearchParams();
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if ((k === 'view' && v === 'board') || (k === 'lane' && v === 'board')) return;
      if (v !== '' && v !== null && v !== undefined) q.set(k, v);
    });
    var s = q.toString();
    return s ? '?' + s : 'index.html';
  }
  function show(params) {
    try { history.pushState(null, '', url(params)); } catch (e) { location.assign(url(params)); return; }
    render();
    window.scrollTo(0, 0);
  }
  window.onpopstate = function () { render(); };

  // ---------------------------------------------------------------- the board

  var COL = {
    rank: { l: 'Rank', n: 1, w: 60, d: 'asc', sv: function (r) { return r.rank === null ? 1e9 : r.rank; }, c: function (r, i) { return r.rank === null ? '<span class="muted">' + i + '</span>' : r.rank; } },
    proto: { l: 'Protocol', cls: 'proto', d: 'asc', sv: function (r) { return r.name.toLowerCase(); }, c: function (r, i, lane) {
      return '<span class="name">' + esc(r.name) + '</span>' + (r.symbol ? '<span class="sym">' + esc(r.symbol) + '</span>' : '') + '<span class="sub">' + (lane === 'board' ? tag(r.lane) : '') + esc(chains(r)) + '</span>';
    } },
    cat: { l: 'Category', w: 180, d: 'asc', sv: function (r) { return (r.category || '~').toLowerCase(); }, c: function (r) { return r.reason ? '<span class="why">' + esc(r.reason) + '</span>' : esc(r.category || 'No category'); } },
    tvl: { l: 'TVL', n: 1, w: 80, d: 'desc', sv: function (r) { return r.tvl_usd; }, c: function (r) { return money(r.tvl_usd); } },
    chg: { l: '7d', n: 1, w: 68, d: 'desc', sv: function (r) { return r.change_7d === null ? -1e9 : r.change_7d; }, c: function (r) { return chg(r.change_7d); } },
    age: { l: 'No token for', n: 1, w: 106, d: 'desc', sv: function (r) { return r.age_days === null ? -1 : r.age_days; }, c: function (r) { return age(r.age_days); } },
    value: { l: 'Value if launched', n: 1, w: 150, d: 'desc', sv: function (r) { return r.value; }, c: function (r) { return money(r.value); } },
    odds: { l: 'Launch odds', n: 1, w: 120, d: 'desc', sv: function (r) { return r.odds; }, c: function (r) { return pct(r.odds, 1) + '<span class="track radar"><i style="width:' + Math.round(r.odds * 100) + '%"></i></span>'; } },
    implied: { l: 'Implied value', n: 1, w: 142, cls: 'imp', d: 'desc', sv: function (r) { return r.implied; }, c: function (r) { return money(r.implied) + '<span class="track radar"><i style="width:' + Math.max(2, Math.round(r.implied / MAX_IMPLIED * 100)) + '%"></i></span>'; } },
    farm: { l: 'Farm cost', n: 1, w: 126, d: 'asc', sv: function (r) { return r.farm ? r.farm.fee_usd : 1e9; }, c: function (r) {
      return r.farm ? '<span class="l1">' + cash(r.farm.fee_usd) + ' fees</span><span class="l2">' + cash(r.farm.capital_usd) + ' on ' + esc(r.farm.chain) + '</span>' : '<span class="muted">token trades</span>';
    } },
    time: { l: 'Time', n: 1, w: 98, d: 'asc', sv: function (r) { return r.farm ? r.farm.minutes : 1e9; }, c: function (r) { return r.farm ? '<span class="l1">' + dur(r.farm.minutes) + '</span><span class="l2">over ' + r.farm.days + ' days</span>' : '<span class="muted">' + DASH + '</span>'; } },
    mcap: { l: 'Market cap', n: 1, w: 124, cls: 'imp', d: 'desc', sv: function (r) { return r.mcap_usd === null ? -1 : r.mcap_usd; }, c: function (r) { return r.mcap_usd !== null && r.mcap_usd > 0 ? money(r.mcap_usd) : '<span class="muted">not reported</span>'; } },
    fit: { l: 'The fit says', n: 1, w: 124, d: 'desc', sv: function (r) { return r.value; }, c: function (r) {
      var res = r.mcap_usd !== null && r.mcap_usd > 0 ? Math.log(r.mcap_usd) - Math.log(r.value) : null;
      return '<span class="l1">' + money(r.value) + '</span><span class="l2">' + (res === null ? 'no cap to check' : 'market ' + signed(res, 2) + ' log') + '</span>';
    } },
  };
  var SETS = {
    launch: ['rank', 'proto', 'cat', 'tvl', 'chg', 'age', 'value', 'odds', 'implied', 'farm', 'time'],
    trades: ['rank', 'proto', 'cat', 'tvl', 'chg', 'age', 'mcap', 'fit'],
    offlist: ['rank', 'proto', 'cat', 'tvl', 'chg', 'age', 'value', 'odds', 'farm', 'time'],
  };
  var DEFAULT_SORT = { launch: 'rank', trades: 'mcap', offlist: 'value' };

  function kpi(label, value, sub) { return '<div class="kpi"><span class="l">' + label + '</span><span class="v">' + value + '</span><span class="s">' + sub + '</span></div>'; }
  function head(lane) {
    var c = D.counts;
    var V = F.value;
    var O = F.odds;
    var model = '<b>Implied value = value if launched × launch odds</b>: a fit of token market cap on TVL and category over the ' + V.n + ' tokens the snapshot knows, times a ' + O.horizon_days + '-day launch odds from a hazard fit on ' + O.n + ' dated protocols.';
    var T = {
      board: [c.launch + ' protocols record no token and may still launch one, ranked by what each launch is worth.', model + ' Every figure is computed from the snapshot; none is typed by hand.'],
      watchlist: ['The ' + c.watchlist + ' protocols on the snapshot\'s watchlist, ranked by implied value.', 'At or above the ' + money(D.floor_usd) + ' floor, no token on record, not a wrapped, staked or bridged product: the house\'s list, re-ranked by the model instead of by TVL. ' + model],
      early: [c.early + ' early protocols below the ' + money(D.floor_usd) + ' floor, ranked by implied value.', 'The radar\'s own finds: the watchlist rule applied below the floor, where a position is cheaper to open. ' + model],
      trades: [c.trades + ' protocols whose token already trades, shown at the market\'s own figures.', 'Not ranked as launches. Market cap is the snapshot\'s figure; "The fit says" is what the value model would have guessed from TVL and category alone, which is how the fit is checked against ' + WITH_CAP.length + ' real tokens.'],
      offlist: [c.offlist + ' exchanges, bridges, staked products and versions: no token on record, no launch of their own to rank.', 'The watchlist rule leaves these out at any size. They are listed with the value and odds the model gives them and the reason each is off the list.'],
    };
    return '<section class="head"><h1>' + T[lane][0] + '</h1><div class="headrow"><p class="lede">' + T[lane][1] + '</p><div class="kpis">' +
      kpi('Accounted for', group(c.all), 'every protocol in the snapshot') +
      kpi('Launch candidates', group(c.launch), c.watchlist + ' watchlist · ' + c.early + ' early') +
      kpi('Token trades', group(c.trades), 'set apart, never ranked') +
      kpi('Exchanges & products', group(c.offlist), 'no launch of their own') + '</div></div></section>';
  }
  function tabs(lane) {
    var c = D.counts;
    var t = [['board', 'Board', c.launch], ['watchlist', 'Watchlist', c.watchlist], ['early', 'Early', c.early], ['trades', 'Token trades', c.trades], ['offlist', 'Exchanges & products', c.offlist]];
    return '<nav class="tabs">' + t.map(function (x) {
      return '<a class="tab' + (x[0] === lane ? ' on' : '') + '" href="' + url(boardParams(x[0])) + '">' + x[1] + '<span class="c">' + group(x[2]) + '</span></a>';
    }).join('') + '<span class="right">Click a column to sort · click a row for its terms and plan · <a href="?view=method">How the model works</a></span></nav>';
  }
  function select(name, label, values, current) {
    return '<label class="fl" for="f-' + name + '">' + label + '</label><span class="sel"><select id="f-' + name + '" data-f="' + name + '"><option value="">Any ' + label.toLowerCase() + '</option>' +
      values.map(function (v) { return '<option' + (v === current ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join('') + '</select></span>';
  }
  function chip(label, value, href) { return '<span class="chip">' + label + ': ' + esc(value) + '<a href="' + href + '" aria-label="Remove this filter">×</a></span>'; }
  function chips(lane, category, chain, q) {
    var out = [];
    if (category) out.push(chip('Category', category, url(boardParams(lane, '', chain, q))));
    if (chain) out.push(chip('Chain', chain, url(boardParams(lane, category, '', q))));
    if (q) out.push(chip('Search', q, url(boardParams(lane, category, chain, ''))));
    if (out.length) out.push('<a class="clear" href="' + url(boardParams(lane)) + '">Clear all</a>');
    return out.join('');
  }
  function rowHtml(r, kind, i, lane) {
    return '<tr data-slug="' + r.slug + '"' + (r.rank !== null && r.rank <= 3 ? ' class="top"' : '') + '>' + SETS[kind].map(function (k) {
      var c = COL[k];
      return '<td' + (c.n || c.cls ? ' class="' + (c.n ? 'num' : '') + (c.cls ? ' ' + c.cls : '') + '"' : '') + '>' + c.c(r, i, lane) + '</td>';
    }).join('') + '</tr>';
  }
  function resultText(n, all, key, dir) {
    return '<b>' + group(n) + '</b> of ' + group(all) + ' protocols · ' + (key === 'rank' && dir === 'asc' ? 'ranked by implied value, highest first' : 'sorted by ' + COL[key].l.toLowerCase() + ' ' + (dir === 'asc' ? '↑' : '↓'));
  }

  function renderBoard(p) {
    var lane = p.get('lane') || 'board';
    if (!LANES[lane]) lane = 'board';
    var kind = KIND[lane];
    var pool = rows.filter(function (r) { return LANES[lane].indexOf(r.lane) >= 0; });
    var category = p.get('category') || '';
    var chain = p.get('chain') || '';
    var q = (p.get('q') || '').trim().toLowerCase();
    var key = p.get('sort') || DEFAULT_SORT[kind];
    if (SETS[kind].indexOf(key) < 0) key = DEFAULT_SORT[kind];
    var dir = p.get('dir') === 'asc' || p.get('dir') === 'desc' ? p.get('dir') : COL[key].d;
    var sv = COL[key].sv;
    /** The board's order: by the sorted column, then by rank, then by name. */
    var sorted = function (l) {
      return l.sort(function (a, b) {
        var x = sv(a), y = sv(b);
        var c = typeof x === 'string' ? (x < y ? -1 : x > y ? 1 : 0) : x - y;
        return (dir === 'asc' ? c : -c) || (a.rank || 1e9) - (b.rank || 1e9) || (a.name < b.name ? -1 : 1);
      });
    };
    var matches = function (r, words) { return (r.name + ' ' + r.category + ' ' + r.chains.join(' ') + ' ' + r.slug).toLowerCase().indexOf(words) >= 0; };
    var kept = function (words) {
      return sorted(pool.filter(function (r) { return (!category || r.category === category) && (!chain || r.chains.indexOf(chain) >= 0) && (!words || matches(r, words)); }));
    };
    var list = kept(q);
    var empty = '<tr><td class="empty" colspan="' + SETS[kind].length + '">No protocol matches these filters.</td></tr>';
    var uniq = function (f) { var s = {}, out = []; pool.forEach(function (r) { f(r).forEach(function (v) { if (!s[v]) { s[v] = 1; out.push(v); } }); }); return out.sort(); };
    var draw = function (l) { return l.length ? l.map(function (r, i) { return rowHtml(r, kind, i + 1, lane); }).join('') : empty; };
    app.innerHTML = head(lane) + tabs(lane) +
      '<div class="filters"><span class="search"><i aria-hidden="true"></i><input id="f-q" type="search" placeholder="Search a protocol, category or chain" value="' + esc(q) + '" autocomplete="off"></span>' +
      select('category', 'Category', uniq(function (r) { return [r.category || 'No category']; }), category) +
      select('chain', 'Chain', uniq(function (r) { return r.chains; }), chain) +
      '<span class="results" id="results">' + resultText(list.length, pool.length, key, dir) + '</span></div>' +
      '<div class="chips" id="chips">' + chips(lane, category, chain, q) + '</div>' +
      '<div class="tablewrap"><table class="board"><colgroup>' + SETS[kind].map(function (k) { return '<col' + (COL[k].w ? ' style="width:' + COL[k].w + 'px"' : '') + '>'; }).join('') + '</colgroup><thead><tr>' + SETS[kind].map(function (k) {
        var c = COL[k];
        return '<th class="s' + (c.n ? ' num' : '') + (k === key ? ' on' : '') + '" data-k="' + k + '" title="Sort by ' + c.l.toLowerCase() + '">' + (k === 'age' && kind === 'trades' ? 'Tracked for' : c.l) + (k === key ? '<span class="ar">' + (dir === 'asc' ? '▴' : '▾') + '</span>' : '') + '</th>';
      }).join('') + '</tr></thead><tbody id="tbody">' + draw(list) + '</tbody></table></div>';
    app.setAttribute('aria-busy', 'false');

    var open = function (tr) { tr.addEventListener('click', function () { show({ view: 'detail', slug: tr.getAttribute('data-slug') }); }); };
    app.querySelectorAll('tbody tr[data-slug]').forEach(open);
    app.querySelectorAll('th.s').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        show(boardParams(lane, category, chain, q, k, k === key ? (dir === 'asc' ? 'desc' : 'asc') : COL[k].d));
      });
    });
    app.querySelectorAll('select[data-f]').forEach(function (s) {
      s.addEventListener('change', function () {
        var v = {};
        v[s.getAttribute('data-f')] = s.value;
        show(boardParams(lane, v.category !== undefined ? v.category : category, v.chain !== undefined ? v.chain : chain, q));
      });
    });
    // Typing filters the rows in place, so the caret stays in the box; the address follows.
    document.getElementById('f-q').addEventListener('input', function () {
      var value = this.value.trim().toLowerCase();
      var shown = kept(value);
      try { history.replaceState(null, '', url(boardParams(lane, category, chain, value, key === DEFAULT_SORT[kind] ? '' : key, dir === COL[key].d ? '' : dir))); } catch (e) { /* the address stays; the board still filters */ }
      var body = document.getElementById('tbody');
      body.innerHTML = draw(shown);
      body.querySelectorAll('tr[data-slug]').forEach(open);
      document.getElementById('results').innerHTML = resultText(shown.length, pool.length, key, dir);
      document.getElementById('chips').innerHTML = chips(lane, category, chain, value);
    });
  }

  // ---------------------------------------------------------------- one protocol

  var TERMS_HEAD = '<tr><td class="h">term · its figures</td><td class="h n">log points</td><td class="h n">multiplies</td></tr>';
  function term(label, note, points, mult) {
    return '<tr><td>' + label + ' <span class="h">' + note + '</span></td><td class="n">' + (points === null ? '' : signed(points, 2)) + '</td><td class="n">' + (mult || '') + '</td></tr>';
  }
  function dstat(label, value, big) { return '<div class="dstat"><span class="l">' + label + '</span><span class="v' + (big ? ' big' : '') + '">' + value + '</span></div>'; }

  /** Token value against TVL: every token with a market cap (hollow), the pre-token peers of its category (filled), the fit's line, this one ringed. */
  function scatter(r, own) {
    var W = 600, Hh = 286, left = 46, right = 18, top = 22, bottom = 34;
    var x0 = Math.log(3e6), x1 = Math.log(3e11), y0 = Math.log(1e5), y1 = Math.log(1e12);
    var X = function (v) { return (left + (Math.log(v) - x0) / (x1 - x0) * (W - left - right)).toFixed(1); };
    var Y = function (v) { return (top + (y1 - Math.log(v)) / (y1 - y0) * (Hh - top - bottom)).toFixed(1); };
    var V = F.value;
    var peers = peersOf(r) >= 4 ? PRE.filter(function (o) { return o.category === r.category && o.slug !== r.slug; }) : PRE.filter(function (o) { return o.slug !== r.slug; });
    var u = effect(V, r.category);
    var fit = function (tvl) { return Math.exp(V.intercept + V.ln_tvl * Math.log(tvl) + u); };
    var s = [];
    [1e7, 1e8, 1e9, 1e10, 1e11].forEach(function (t) { s.push('<line class="grid" x1="' + X(t) + '" y1="' + top + '" x2="' + X(t) + '" y2="' + (Hh - bottom) + '"/><text x="' + X(t) + '" y="' + (Hh - bottom + 15) + '" text-anchor="middle">' + tick(t) + '</text>'); });
    [1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12].forEach(function (t) { s.push('<line class="grid" x1="' + left + '" y1="' + Y(t) + '" x2="' + (W - right) + '" y2="' + Y(t) + '"/><text x="' + (left - 7) + '" y="' + (+Y(t) + 3.5).toFixed(1) + '" text-anchor="end">' + tick(t) + '</text>'); });
    WITH_CAP.forEach(function (o) { s.push('<circle class="dot" cx="' + X(o.tvl_usd) + '" cy="' + Y(o.mcap_usd) + '" r="3.2"/>'); });
    peers.forEach(function (o) { s.push('<circle class="peer" cx="' + X(o.tvl_usd) + '" cy="' + Y(o.value) + '" r="2.7"/>'); });
    var band = 0.67 * V.sigma;
    var xs = [3e6, 1e7, 3e7, 1e8, 3e8, 1e9, 3e10, 3e11];
    s.push('<path class="band" d="M' + xs.map(function (x) { return X(x) + ' ' + Y(fit(x) * Math.exp(band)); }).join('L') + 'L' + xs.slice().reverse().map(function (x) { return X(x) + ' ' + Y(fit(x) * Math.exp(-band)); }).join('L') + 'Z"/>');
    s.push('<path class="line" d="M' + X(3e6) + ' ' + Y(fit(3e6)) + 'L' + X(3e11) + ' ' + Y(fit(3e11)) + '"/>');
    s.push('<circle class="ring" cx="' + X(r.tvl_usd) + '" cy="' + Y(own) + '" r="6.5"/>');
    var lx = +X(r.tvl_usd) + 12;
    s.push('<text class="lab" x="' + (lx > W - 210 ? lx - 215 : lx).toFixed(1) + '" y="' + (+Y(own) - 10).toFixed(1) + '">' + esc(r.name) + ' · ' + money(own) + '</text>');
    s.push('<line class="axis" x1="' + left + '" y1="' + (Hh - bottom) + '" x2="' + (W - right) + '" y2="' + (Hh - bottom) + '"/><line class="axis" x1="' + left + '" y1="' + top + '" x2="' + left + '" y2="' + (Hh - bottom) + '"/>');
    s.push('<text x="' + (W - right) + '" y="' + (Hh - 3) + '" text-anchor="end">TVL, log scale</text><text x="' + left + '" y="9">Token value, log scale</text>');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Token value against TVL: tokens with a market cap, the pre-token peers of ' + esc(r.name) + ' and the fit">' + s.join('') + '</svg>';
  }

  /** The rows around one on the board: its neighbours, as links. */
  function neighbours(r) {
    var at = ranked.indexOf(r);
    if (at < 0) return '';
    var link = function (o) { return '<a class="nb" href="' + url({ view: 'detail', slug: o.slug }) + '">#' + o.rank + ' ' + esc(o.name) + ' ' + money(o.implied) + '</a>'; };
    var prev = at > 0 ? ranked[at - 1] : null;
    var next = ranked.slice(at + 1, at + 3);
    return '<p class="nbrow"><span>On the board</span>' + (prev ? link(prev) : '') + '<b>' + esc(r.name) + '</b>' + next.map(link).join('') + '</p>';
  }

  function planHtml(r) {
    if (!r.farm) return '<section class="plan"><h2>Farm plan</h2><p class="lead">The token already trades' + (r.symbol ? ' as ' + esc(r.symbol) : '') + ', so there is no launch to farm and no plan to cost. A holder stakes or locks it where the protocol pays incentives and votes with it where it governs.</p></section>';
    var fee = 0;
    var work = 0;
    var body = r.steps.map(function (s, i) {
      fee = +(fee + s[1]).toFixed(2);
      work += s[3];
      var dash = '<span class="muted">' + DASH + '</span>';
      return '<tr><td>' + (i + 1) + '</td><td class="act">' + esc(s[0]) + '</td><td class="n">' + (s[1] > 0 ? cash(s[1]) : dash) + '</td><td class="n">' + (s[2] > 0 ? cash(s[2]) : dash) + '</td><td class="n">' + (s[3] ? dur(s[3]) : dash) + '</td><td class="n">' + (s[4] ? s[4] + ' days' : dash) + '</td><td class="n">' + cash(fee) + '</td><td class="n">' + dur(work) + '</td></tr>';
    }).join('');
    return '<section class="plan"><div class="planhead"><h2>Farm plan on ' + esc(r.farm.chain) + ' · ' + r.steps.length + ' steps</h2><p class="lead"><b>' + cash(r.farm.fee_usd) + '</b> fees · <b>' + cash(r.farm.capital_usd) + '</b> at work · <b>' + dur(r.farm.minutes) + '</b> of work over <b>' + r.farm.days + ' days</b></p></div>' +
      '<table class="plan"><colgroup><col style="width:24px"><col><col style="width:84px"><col style="width:92px"><col style="width:84px"><col style="width:84px"><col style="width:104px"><col style="width:104px"></colgroup><thead><tr><th>#</th><th>Step</th><th class="n">Fees</th><th class="n">Capital in</th><th class="n">Time</th><th class="n">Calendar</th><th class="n">Running fees</th><th class="n">Running work</th></tr></thead><tbody>' + body +
      '<tr class="sum"><td></td><td>All ' + r.steps.length + ' steps</td><td class="n">' + cash(r.farm.fee_usd) + '</td><td class="n">' + cash(r.farm.capital_usd) + '</td><td class="n">' + dur(r.farm.minutes) + '</td><td class="n">' + r.farm.days + ' days</td><td class="n"></td><td class="n"></td></tr></tbody></table>' +
      (r.lane === 'offlist' ? '<p class="note">Off the watchlist (' + esc(r.reason) + '): costed for completeness, not ranked.</p>' : '') + '</section>';
  }

  function renderDetail(p) {
    var r = bySlug[p.get('slug')];
    if (!r) return renderBoard(new URLSearchParams(''));
    var V = F.value;
    var O = F.odds;
    var trades = r.lane === 'trades';
    var market = r.mcap_usd !== null && r.mcap_usd > 0 ? r.mcap_usd : null;
    var lnT = Math.log(Math.max(r.tvl_usd, 1));
    var g = growth(r);
    var gPts = (g >= 0 ? '+' : MINUS) + Math.abs(g).toFixed(1) + ' pts';
    var vT = V.ln_tvl * lnT;
    var vE = effect(V, r.category);
    var oT = O.ln_tvl * lnT;
    var oG = O.growth * g;
    var oE = effect(O, r.category);
    var linear = O.intercept + oT + oG + oE;
    var mult = Math.exp(linear);
    var H = function (t) { return Math.log1p(Math.pow(Math.max(t, 0) / O.scale_days, O.shape)); };
    var dH = H(r.age_used + O.horizon_days) - H(r.age_used);
    var valuePanel =
      '<div class="eq">' + (trades
        ? '<span class="t"><span class="v">' + money(market === null ? 0 : market) + '</span><span class="l">market cap</span></span><span class="op">against the fit\'s</span><span class="t"><span class="v res">' + money(r.value) + '</span><span class="l">value if launched</span></span>'
        : '<span class="t"><span class="v">' + money(r.value) + '</span><span class="l">value if launched</span></span><span class="op">×</span><span class="t"><span class="v">' + pct(r.odds, 1) + '</span><span class="l">launch odds</span></span><span class="op">=</span><span class="t"><span class="v res">' + money(r.implied) + '</span><span class="l">implied value</span></span>') + '</div>' +
      '<table class="terms">' + TERMS_HEAD +
      term('Intercept', 'a ' + V.intercept, V.intercept, times(Math.exp(V.intercept), 0)) +
      term('log TVL', lnT.toFixed(2) + ' × b ' + V.ln_tvl, vT, times(Math.exp(vT), 0)) +
      term('7-day growth', gPts + ' × c ' + V.growth + (V.growth_binds ? ' (held)' : ''), V.growth * g, times(Math.exp(V.growth * g), 2)) +
      term('Category: ' + esc(r.category || 'none'), catNote(r.category), vE, times(Math.exp(vE), 2)) +
      '<tr class="sum"><td>log(mcap) ' + signed(V.intercept + vT + V.growth * g + vE, 2) + '</td><td></td><td class="n">' + money(r.value) + '</td></tr></table>' +
      '<p class="note">R² ' + V.r2 + ', residual σ ' + V.sigma + ': half the tokens land within about ×' + Math.exp(-0.67 * V.sigma).toFixed(2) + ' to ×' + Math.exp(0.67 * V.sigma).toFixed(1) + ' of the fit.' + (trades ? (market === null ? ' No market cap is on record, so there is nothing to check it against.' : ' The market pays ' + times(market / r.value, 2) + ' the fit (' + signed(Math.log(market) - Math.log(r.value), 2) + ' log points).') : ' Growth\'s fitted sign is negative on this one falling week, so c is held at 0 and growth is left to the odds.') + '</p>';
    var oddsPanel =
      '<table class="terms">' + TERMS_HEAD +
      term('Intercept', 'a ' + O.intercept, O.intercept, '') +
      term('log TVL', lnT.toFixed(2) + ' × b ' + O.ln_tvl, oT, '') +
      term('7-day growth', gPts + ' × w ' + O.growth + ' (stated)', oG, '') +
      term('Category: ' + esc(r.category || 'none'), catNote(r.category), oE, '') +
      term('Hazard multiplier', 'e^' + linear.toFixed(2), linear, times(mult, 2)) +
      term('Days without a token', r.age_used + ' → ' + (r.age_used + O.horizon_days) + ', H +' + dH.toFixed(3), null, times(dH, 3)) +
      '<tr class="sum"><td>1 − e^(−' + mult.toFixed(2) + ' × ' + dH.toFixed(3) + ')</td><td></td><td class="n">' + pct(r.odds, 1) + '</td></tr></table>' +
      '<p class="note">A proportional-hazards fit on ' + O.n + ' dated protocols, ' + O.events + ' with a token (concordance ' + O.concordance + '). Odds climb through the first year without a token and fade after two.' +
      (r.age_days === null ? ' Its tracking day is not on record: the median, ' + r.age_used + ' days, is used.' : '') +
      (trades ? ' The token already trades, so this is the fit checked against a known outcome, not a forecast.' : '') + '</p>';
    app.innerHTML =
      '<section class="dhead"><div><a class="back" href="' + url(boardParams()) + '">← Board</a><h1>' + esc(r.name) + '</h1><div class="sub">' + tag(r.lane) + esc(r.category || 'No category') + ' · ' + esc(chains(r, 52)) + ' · ' + (trades ? 'token trades' + (r.symbol ? ' as ' + esc(r.symbol) : '') : 'records no token') + (r.lane === 'offlist' ? ' · ' + esc(r.reason) : '') + '</div></div><div class="dstats">' +
      (trades ? dstat('Market cap', money(market === null ? 0 : market), true) + dstat('Cap ÷ TVL', market === null ? DASH : (market / r.tvl_usd).toFixed(2) + '×') + dstat('The fit says', money(r.value)) : dstat('Rank', r.rank === null ? 'not ranked' : '#' + r.rank + ' of ' + ranked.length) + dstat('Implied value', money(r.implied), true) + dstat('Value if launched', money(r.value))) +
      dstat('TVL', money(r.tvl_usd)) + dstat('7 days', chg(r.change_7d)) + dstat(trades ? 'Tracked for' : 'No token for', age(r.age_days)) + '</div></section>' +
      '<section class="dgrid">' +
      '<div class="panel"><h2>' + (trades ? 'The market\'s figure against the fit' : 'Implied value, split into its terms') + '</h2>' + valuePanel + neighbours(r) + '</div>' +
      '<div class="panel"><h2>' + (trades ? 'Launch odds · what the fit would have said' : 'Launch odds · the next ' + O.horizon_days + ' days') + '</h2>' + oddsPanel + '</div>' +
      '<div class="panel"><h2>' + (trades ? 'Market cap against TVL' : 'Value if launched against TVL') + '</h2>' + scatter(r, trades && market !== null ? market : r.value) +
      '<p class="note">Hollow: the ' + WITH_CAP.length + ' tokens with a market cap. Filled: the pre-token protocols of ' + (peersOf(r) >= 4 ? esc(r.category) : 'every category') + ' at the value the fit gives them. Line and band: the fit, and where half the tokens land. Ringed: ' + esc(r.name) + '.</p></div>' +
      '</section>' + planHtml(r) +
      '<div class="dfoot"><b>Method.</b> Value if launched: least squares of log market cap on log TVL and category over ' + V.n + ' tokens (R² ' + V.r2 + '). Launch odds: a proportional-hazards fit over ' + O.n + ' dated protocols (concordance ' + O.concordance + '), read for the next ' + O.horizon_days + ' days. Implied value is their product: this entry\'s own claim, not a prediction that a token is issued. <b>Provenance.</b> Snapshot ' + D.as_of + ', ' + esc(D.source) + '; every figure is computed by main.ts at build time. <a href="?view=method">The model in full</a></div>';
    app.setAttribute('aria-busy', 'false');
  }

  // ---------------------------------------------------------------- the method

  function renderMethod() {
    var V = F.value;
    var O = F.odds;
    var c = D.counts;
    var se = function (v) { return v === null ? DASH : v.toFixed(2); };
    var coef = function (label, b, s) { return '<tr><td>' + label + '</td><td class="n">' + signed(b, 4) + '</td><td class="n">' + se(s) + '</td></tr>'; };
    var head2 = '<tr><th>Category</th><th class="n">Effect (log)</th><th class="n">Against ' + esc(V.reference) + '</th><th class="n">In the fit</th></tr>';
    var cats = function (m) {
      return m.effects.map(function (e) { return '<tr><td>' + esc(e.category) + '</td><td class="n">' + signed(e.effect, 2) + '</td><td class="n">×' + e.multiple.toFixed(2) + '</td><td class="n">' + e.n + '</td></tr>'; }).join('') +
        '<tr><td>' + V.shared_categories.length + ' smaller categories, one shared effect</td><td class="n">' + signed(m.shared.effect, 2) + '</td><td class="n">×' + m.shared.multiple.toFixed(2) + '</td><td class="n">' + m.shared.n + '</td></tr>';
    };
    var terms = '<tr><th>Term</th><th class="n">Coefficient</th><th class="n">Std. error</th></tr>';
    app.innerHTML = '<section class="method"><h1>How the radar works</h1><p>Every figure on this page is computed by <b>main.ts</b> from the sealed snapshot of ' + c.all + ' protocols (' + esc(D.source) + '), dated ' + D.as_of + '. No protocol is named in the code, nothing is typed by hand and nothing is fetched.</p>' +
      '<h2>1 · What is ranked, and what is set apart</h2><table><tr><th>Lane</th><th>Rule, read from the snapshot\'s own fields</th><th class="n">Protocols</th></tr>' +
      '<tr><td><i class="tag wl">Watchlist</i></td><td>On the snapshot\'s own list: at or above the ' + money(D.floor_usd) + ' floor, no token on record, not a wrapped, staked or bridged product. Ranked with the early lane.</td><td class="n">' + c.watchlist + '</td></tr>' +
      '<tr><td><i class="tag ea">Early</i></td><td>Below the floor and kept by the watchlist rule\'s own filters: not an exchange, not a bridged, staked or restaked category, no wrapped or staked word in the name, no version marker. Ranked with the watchlist.</td><td class="n">' + c.early + '</td></tr>' +
      '<tr><td><i class="tag tr">Token trades</i></td><td>A CoinGecko id, a symbol or a market cap on record: the market\'s own figures, never ranked as a launch.</td><td class="n">' + c.trades + '</td></tr>' +
      '<tr><td><i class="tag off">Off the list</i></td><td>No token on record and out at any size: exchanges, bridges, staked or restaked products, versioned deployments, and products filed under a parent protocol (the rule\'s one clause the snapshot cannot show). Listed, not ranked.</td><td class="n">' + c.offlist + '</td></tr></table>' +
      '<h2>2 · Value if launched</h2><p><b>log(mcap) = a + b · log(TVL) + c · growth + category effect</b>, by ordinary least squares on the ' + V.n + ' protocols that record a positive market cap. It explains <b>R² ' + V.r2 + '</b> of their variation; a residual σ of ' + V.sigma + ' on the log scale means half of them land within about ×' + Math.exp(-0.67 * V.sigma).toFixed(2) + ' to ×' + Math.exp(0.67 * V.sigma).toFixed(1) + ' of the fit. A category with enough tokens of its own has an effect of its own; the rest share one.</p>' +
      '<p>Growth is offered under one constraint, <b>c ≥ 0</b>: a week of growth may not lower a token\'s value. The unconstrained fit gives c ' + signed(V.growth_unconstrained, 3) + ' (se ' + V.growth_unconstrained_se + '): in the snapshot\'s falling week the oldest tokens fell hardest, a fact about that week rather than about tokens. So the constraint binds, c = 0, and growth is left to the odds.</p>' +
      '<table>' + terms + coef('a · intercept', V.intercept, V.intercept_se) + coef('b · log(TVL)', V.ln_tvl, V.ln_tvl_se) + coef('c · 7-day growth (constrained)', V.growth, V.growth_unconstrained_se) + '</table>' +
      '<table>' + head2 + cats(V) + '</table>' +
      '<h2>3 · Launch odds</h2><p><b>Odds = 1 − e^( − e^(a + b · log(TVL) + w · growth + category effect) × (H(age + 365) − H(age)) )</b>, a proportional-hazards fit over the ' + O.n + ' dated protocols, ' + O.events + ' of them with a token: each one\'s days tracked are its exposure, whether it records a token today the event. The baseline is log-logistic, H(t) = ln(1 + (t/' + O.scale_days + ')' + O.shape + '), its scale and shape chosen from a grid by the likelihood (concordance ' + O.concordance + ', pseudo-R² ' + O.pseudo_r2 + ').</p>' +
      '<p>Odds climb through a protocol\'s first year without a token and fade after two, and a protocol growing fast is likelier to launch. Growth\'s weight <b>w = ' + O.growth + '</b> is stated, not fitted: its fitted sign is ' + signed(O.growth_fitted, 3) + ' (se ' + O.growth_fitted_se + ') on this one falling week, and shrinking is no argument for a launch. A protocol whose tracking day is not on record is read at the median, ' + O.unknown_age_days + ' days.</p>' +
      '<table>' + terms + coef('a · intercept', O.intercept, O.intercept_se) + coef('b · log(TVL)', O.ln_tvl, O.ln_tvl_se) + coef('w · 7-day growth (stated)', O.growth, O.growth_fitted_se) + '</table>' +
      '<table>' + head2 + cats(O) + '</table>' +
      '<h2>4 · Farm plans</h2><p>Each plan is built from the protocol\'s own record. It works on <b>the first well-known chain the protocol lists</b>, else the first it lists. The deposit is <b>scaled to its size on a log scale</b>, about $150 at a $5M protocol and $2,500 at a $10B one: the position of one ordinary user. It holds for <b>90 days under 180 days old, 75 under a year, 60 after</b>, with one move a week. Fees are stated per chain (Ethereum about $3 a transaction, Tron $1.50, Bitcoin $2.50, the large L2s and Solana a few cents) and never include the deposit, which stays the farmer\'s own.</p>' +
      '<h2>5 · What the model cannot know</h2><p>To record no token is not to have none: a protocol on the list may still have a token its DefiLlama record does not carry, and a stablecoin or a bridge may be a token in all but the record. The snapshot is one day in a falling week, so growth is one week\'s noise, and the odds say nothing about when a launch comes. The implied value is this entry\'s own reading of the snapshot\'s figures, never a promise, and a farm plan is a costed routine, never advice.</p></section>';
    app.setAttribute('aria-busy', 'false');
  }

  // ---------------------------------------------------------------- draw

  function render() {
    var p = qs();
    var view = p.get('view') || 'board';
    document.getElementById('bar-meta').innerHTML = 'Snapshot <b>' + D.as_of + '</b> · DefiLlama protocol index · ' + D.model_version + ' model';
    document.querySelectorAll('.bar-nav a').forEach(function (a) { a.className = a.getAttribute('data-nav') === view ? 'on' : ''; });
    if (view === 'detail') renderDetail(p);
    else if (view === 'method') renderMethod();
    else renderBoard(p);
  }
  render();
})();
