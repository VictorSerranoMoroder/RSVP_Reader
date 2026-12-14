/**
 * Article-cleaning test corpus (acceptance criterion #7).
 *
 * Twenty pages that copy the structure and clutter of common real-world
 * templates (news sites with ads, WordPress/Ghost/Blogger/Substack/Medium
 * style blogs, Wikipedia, documentation, cookie banners, comment sections,
 * table layouts, ...). Article text is generated (deterministically), so the
 * pages can be shipped without third-party content. Each page comes with its
 * reference text: the words a perfect extractor returns.
 */

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EN = {
  subj: ['The council', 'Researchers', 'The new library', 'Local farmers', 'The museum', 'Engineers at the plant', 'Our small team', 'The river authority', 'Several teachers', 'The orchestra', 'Most visitors', 'The city planners', 'A group of volunteers', 'The old bridge', 'The weather service'],
  verb: ['announced', 'reviewed', 'questioned', 'described', 'measured', 'rebuilt', 'compared', 'explained', 'tested', 'recorded', 'expanded', 'documented', 'challenged', 'welcomed', 'planned'],
  obj: ['the budget for next year', 'a careful plan for the coast', 'the results of the long study', 'several changes to the timetable', 'the quality of the water', 'a quieter way to heat homes', 'the history of the valley', 'the cost of the repairs', 'an unusual pattern in the data', 'the needs of older residents', 'a simple test for the soil', 'the shape of the new harbour'],
  tail: ['after months of debate', 'before the winter season', 'with surprising patience', 'despite a few objections', 'in a short public meeting', 'for the first time in decades', 'while the market stayed calm', 'as the evenings grew longer', 'without much fanfare', 'during a busy spring'],
  link: ['and', 'but', 'so', 'while', 'because', 'although'],
  clause: ['many people seemed relieved', 'the mood in town changed', 'critics asked for more detail', 'the numbers told a clear story', 'nobody expected such a quick result', 'the details still matter', 'some questions remain open', 'the work will continue next month'],
  heading: ['What happened next', 'A closer look at the numbers', 'Why it matters', 'The view from the ground', 'Looking ahead', 'How the plan works', 'Early reactions', 'Background', 'The road to this point', 'Open questions'],
  item: ['Shorter waiting times at the clinic', 'A new path along the river', 'Lower energy bills for schools', 'More frequent buses in the evening', 'Better lighting in the old market', 'Free repairs for older bicycles', 'Longer opening hours at the pool'],
};

const ES = {
  subj: ['El ayuntamiento', 'Los investigadores', 'La nueva biblioteca', 'Los agricultores', 'El museo', 'Un grupo de vecinos', 'La orquesta', 'Los urbanistas'],
  verb: ['anunció', 'revisó', 'describió', 'midió', 'comparó', 'explicó', 'presentó', 'defendió'],
  obj: ['el presupuesto del próximo año', 'un plan para la costa', 'los resultados del estudio', 'la calidad del agua', 'la historia del valle', 'el coste de las obras'],
  tail: ['tras meses de debate', 'antes del invierno', 'con mucha paciencia', 'en una reunión pública', 'por primera vez en décadas', 'sin mucho ruido'],
  link: ['y', 'pero', 'porque', 'mientras', 'aunque'],
  clause: ['muchos vecinos se mostraron aliviados', 'el ambiente en la ciudad cambió', 'los críticos pidieron más detalles', 'los números son claros', 'quedan preguntas abiertas'],
  heading: ['Qué pasó después', 'Una mirada a las cifras', 'Por qué importa', 'Las primeras reacciones', 'Lo que viene'],
  item: ['Menos espera en el centro de salud', 'Un nuevo paseo junto al río', 'Más autobuses por la noche'],
};

function makeText(seed, lang = EN) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const sentence = () => {
    let s = `${pick(lang.subj)} ${pick(lang.verb)} ${pick(lang.obj)} ${pick(lang.tail)}`;
    if (r() < 0.6) s += `, ${pick(lang.link)} ${pick(lang.clause)}`;
    return s + (r() < 0.1 ? '!' : '.');
  };
  const paragraph = (n = 3 + Math.floor(r() * 4)) => Array.from({ length: n }, sentence).join(' ');
  return { r, pick, sentence, paragraph, heading: () => pick(lang.heading), item: () => pick(lang.item) };
}

/** Article body: list of { type: 'p'|'h'|'li'|'quote'|'code'|'table'|'verse', text } */
function body(seed, { paras = 8, headings = 2, list = false, quote = false, lang = EN } = {}) {
  const g = makeText(seed, lang);
  const out = [];
  const usedHeadings = new Set();
  for (let i = 0; i < paras; i++) {
    if (headings && i > 0 && i % Math.ceil(paras / (headings + 1)) === 0 && usedHeadings.size < headings) {
      let h;
      do h = g.heading();
      while (usedHeadings.has(h) && usedHeadings.size < lang.heading.length);
      usedHeadings.add(h);
      out.push({ type: 'h', text: h });
    }
    out.push({ type: 'p', text: g.paragraph() });
    if (list && i === 2) {
      const items = new Set();
      while (items.size < 3) items.add(g.item());
      for (const it of items) out.push({ type: 'li', text: it });
    }
    if (quote && i === 4) out.push({ type: 'quote', text: g.sentence() + ' ' + g.sentence() });
  }
  return out;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function renderBody(blocks, { h = 'h2', pClass = '', wrapLi = true } = {}) {
  const out = [];
  let inList = false;
  for (const b of blocks) {
    if (b.type !== 'li' && inList) {
      out.push('</ul>');
      inList = false;
    }
    if (b.type === 'p') out.push(`<p${pClass ? ` class="${pClass}"` : ''}>${esc(b.text)}</p>`);
    else if (b.type === 'h') out.push(`<${h}>${esc(b.text)}</${h}>`);
    else if (b.type === 'quote') out.push(`<blockquote><p>${esc(b.text)}</p></blockquote>`);
    else if (b.type === 'li') {
      if (!inList && wrapLi) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${esc(b.text)}</li>`);
    } else if (b.type === 'code') out.push(`<pre><code>${esc(b.code)}</code></pre>`);
    else if (b.type === 'raw') out.push(b.html);
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

const head = (title, extra = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/s.css">
<style>body{font-family:serif}.ad{min-height:250px}</style>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js', new Date());</script>
${extra}</head>`;

const siteNav = (items) => `<nav class="main-nav"><ul>${items.map((i) => `<li><a href="/${i.toLowerCase()}">${i}</a></li>`).join('')}</ul></nav>`;
const relatedList = (cls, heading, titles) =>
  `<div class="${cls}"><h3>${heading}</h3><ul>${titles.map((t, i) => `<li><a href="/r/${i}">${t}</a></li>`).join('')}</ul></div>`;

const RELATED = ['Ten surprising facts about the harbour', 'Why the bus timetable keeps changing', 'Inside the new concert hall', 'The quiet return of the river otters'];

// ---------------------------------------------------------------------------

const pages = [];
const add = (name, title, blocks, html, extraRef = []) => pages.push({ name, title, blocks, html, extraRef });

// 1. News site with ads, share bar, cookie banner and related list.
{
  const t = 'City Council Approves New Harbour Plan';
  const b = body(101, { paras: 9, headings: 2, list: true });
  add('news-ads', t, b, `${head(`${t} | Coastal Daily`, `<meta property="og:title" content="${t}"><meta property="og:site_name" content="Coastal Daily">
<meta name="author" content="Maria Lopez"><meta property="article:published_time" content="2026-03-02T09:00:00Z">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"${t}","author":{"@type":"Person","name":"Maria Lopez"}}</script>`)}
<body><div id="cookie-banner" class="cookie-consent">We use cookies to personalise content and ads. <button>Accept all</button><button>Manage options</button></div>
<header class="site-header"><a class="logo" href="/">Coastal Daily</a>${siteNav(['News', 'Sport', 'Business', 'Culture', 'Weather'])}</header>
<div class="ad ad-leaderboard"><span class="ad-label">Advertisement</span><a href="https://ads.example">Buy two mattresses, get one free today</a></div>
<main><article class="story"><header><h1>${t}</h1><p class="byline">By Maria Lopez</p><time datetime="2026-03-02">2 March 2026</time></header>
<div class="share-bar"><a href="#">Share on Facebook</a> <a href="#">Share on X</a> <a href="#">Email</a></div>
<div class="story-body">${renderBody(b.slice(0, 4))}
<div class="ad ad-inline" data-ad-slot="mid1"><p>Advertisement</p><p>Low rates on car insurance. Compare quotes now and save money.</p></div>
${renderBody(b.slice(4))}</div>
<div class="newsletter-signup"><h3>Get the morning briefing</h3><p>Sign up for our free newsletter and never miss a story.</p><form><input type="email"><button>Subscribe</button></form></div>
${relatedList('related-articles', 'Related articles', RELATED)}
</article></main>
<aside class="sidebar"><h3>Most popular</h3><ol><li><a href="/1">Storm warning for the weekend</a></li><li><a href="/2">Rail strike called off</a></li></ol></aside>
<footer class="site-footer"><p>© 2026 Coastal Daily. All rights reserved.</p><a href="/privacy">Privacy</a> <a href="/terms">Terms</a></footer>
<script src="https://ads.example/loader.js"></script></body></html>`);
}

// 2. WordPress blog with sidebar widgets, share buttons, related posts and comments.
{
  const t = 'Notes From a Year of Growing Tomatoes';
  const b = body(202, { paras: 8, headings: 3, list: true });
  add('wordpress-blog', t, b, `${head(`${t} – Garden Diary`)}
<body class="post-template-default single single-post"><div id="page" class="site"><a class="skip-link screen-reader-text" href="#content">Skip to content</a>
<header id="masthead" class="site-header"><p class="site-title"><a href="/">Garden Diary</a></p>${siteNav(['Home', 'About', 'Recipes', 'Contact'])}</header>
<div id="content" class="site-content"><div id="primary" class="content-area"><main id="main" class="site-main">
<article id="post-42" class="post-42 post type-post status-publish">
<header class="entry-header"><h1 class="entry-title">${t}</h1><div class="entry-meta"><span class="posted-on">Posted on <time>May 4, 2026</time></span><span class="byline"> by <a href="/author/sam">Sam</a></span></div></header>
<div class="entry-content">${renderBody(b)}
<div class="sharedaddy sd-sharing-enabled"><h3 class="sd-title">Share this:</h3><ul><li><a href="#">Twitter</a></li><li><a href="#">Facebook</a></li></ul></div>
<div id="jp-relatedposts" class="jp-relatedposts"><h3>Related</h3><p><a href="/p/1">Planting garlic in autumn</a></p><p><a href="/p/2">My compost mistakes</a></p></div>
</div>
<footer class="entry-footer"><span class="cat-links">Posted in <a href="/c/veg">Vegetables</a></span><span class="tags-links">Tagged <a>tomatoes</a>, <a>summer</a></span></footer>
</article>
<div id="comments" class="comments-area"><h2 class="comments-title">14 thoughts on “${t}”</h2><ol class="comment-list">
<li class="comment"><article class="comment-body"><footer class="comment-meta"><b>Pat</b> says:</footer><div class="comment-content"><p>Lovely post, my own tomatoes struggled this year because of the cold nights and constant wind on the hill.</p></div></article></li>
<li class="comment"><article class="comment-body"><div class="comment-content"><p>Which variety did you use for the greenhouse? I always wonder about the blight resistant ones and whether they taste as good.</p></div></article></li>
</ol><div id="respond" class="comment-respond"><h3>Leave a Reply</h3><form><textarea></textarea></form></div></div>
</main></div>
<aside id="secondary" class="widget-area"><section class="widget widget_search"><form><input></form></section><section class="widget widget_recent_entries"><h2>Recent Posts</h2><ul><li><a>Spring is here</a></li><li><a>Seed swap report</a></li></ul></section></aside>
</div><footer id="colophon" class="site-footer"><div class="site-info">Proudly powered by WordPress</div></footer></div></body></html>`);
}

// 3. Wikipedia-style page.
{
  const t = 'Harbour seal';
  const g = makeText(303);
  const b = [];
  b.push({ type: 'table', text: '[Table skipped]' });
  for (let i = 0; i < 9; i++) {
    if (i === 3) b.push({ type: 'h', text: 'Description' });
    if (i === 6) b.push({ type: 'h', text: 'Behaviour' });
    b.push({ type: 'p', text: g.paragraph() });
  }
  const withRefs = (s, n) => s.replace(/\. /, `.<sup id="cite_ref-${n}" class="reference"><a href="#cite_note-${n}">[${n}]</a></sup> `);
  const rendered = b
    .map((x, i) => {
      if (x.type === 'table') return `<table class="infobox biota"><tbody><tr><th colspan="2">Harbour seal</th></tr><tr><td>Kingdom:</td><td>Animalia</td></tr><tr><td>Phylum:</td><td>Chordata</td></tr></tbody></table>`;
      if (x.type === 'h') return `<h2><span class="mw-headline" id="${x.text}">${x.text}</span><span class="mw-editsection"><span class="mw-editsection-bracket">[</span><a href="#">edit</a><span class="mw-editsection-bracket">]</span></span></h2>`;
      return `<p>${withRefs(esc(x.text), i + 1)}</p>`;
    })
    .join('\n');
  add('wikipedia', t, b, `${head(`${t} - Wikipedia`)}
<body class="mediawiki"><div id="mw-page-base"></div><div id="mw-head"><div id="p-personal" role="navigation"><ul><li><a>Log in</a></li></ul></div><div id="left-navigation"><a>Article</a><a>Talk</a></div><div id="right-navigation"><a>Read</a><a>Edit</a><a>View history</a></div></div>
<div id="content" class="mw-body" role="main"><h1 id="firstHeading" class="firstHeading">${t}</h1>
<div id="bodyContent"><div id="siteSub" class="noprint">From Wikipedia, the free encyclopedia</div>
<div id="contentSub"></div><a class="mw-jump-link" href="#mw-head">Jump to navigation</a>
<div id="mw-content-text" class="mw-body-content"><div class="mw-parser-output">
<div role="note" class="hatnote navigation-not-searchable">For other uses, see Seal (disambiguation).</div>
${rendered}
<div id="toc" class="toc" role="navigation"><div class="toctitle"><h2>Contents</h2></div><ul><li><a href="#Description">1 Description</a></li><li><a href="#Behaviour">2 Behaviour</a></li></ul></div>
<h2><span class="mw-headline" id="References">References</span></h2>
<div class="reflist"><ol class="references"><li id="cite_note-1"><a href="#cite_ref-1">^</a> <cite>Smith, J. (2019). "Seals of the North". <i>Marine Journal</i>.</cite></li><li id="cite_note-2"><a href="#cite_ref-2">^</a> <cite>Ocean Atlas, p. 12.</cite></li></ol></div>
<h2><span class="mw-headline" id="External_links">External links</span></h2><ul><li><a href="https://commons.example">Media related to Harbour seal at Wikimedia Commons</a></li></ul>
<div role="navigation" class="navbox"><table><tr><th>Extant Carnivora species</th></tr><tr><td><a>Seal</a> · <a>Walrus</a> · <a>Otter</a></td></tr></table></div>
</div></div><div id="catlinks" class="catlinks"><a>Categories</a>: <a>Earless seals</a> | <a>Mammals of the Atlantic Ocean</a></div></div></div>
<div id="mw-panel"><div class="portal"><h3>Navigation</h3><ul><li><a>Main page</a></li><li><a>Contents</a></li><li><a>Random article</a></li></ul></div></div>
<footer id="footer" role="contentinfo"><p>This page was last edited on 3 June 2026.</p><p>Text is available under the Creative Commons Attribution-ShareAlike License.</p></footer></body></html>`);
}

// 4. Documentation page with sidebar, breadcrumbs, code blocks and prev/next.
{
  const t = 'Working with streams';
  const g = makeText(404);
  const b = [
    { type: 'p', text: g.paragraph() },
    { type: 'h', text: 'Creating a stream' },
    { type: 'p', text: g.paragraph() },
    { type: 'code', code: 'const stream = createStream({ highWaterMark: 16 });\nstream.on("data", (chunk) => console.log(chunk));', text: '[Code block skipped]' },
    { type: 'p', text: g.paragraph() },
    { type: 'h', text: 'Handling errors' },
    { type: 'p', text: g.paragraph() },
    { type: 'code', code: 'stream.on("error", (err) => {\n  console.error(err);\n});', text: '[Code block skipped]' },
    { type: 'p', text: g.paragraph() },
    { type: 'h', text: 'Closing a stream' },
    { type: 'p', text: g.paragraph() },
    { type: 'p', text: g.paragraph() },
  ];
  add('docs', t, b, `${head(`${t} - Developer Docs`)}
<body><header class="top-bar">${siteNav(['Guides', 'Reference', 'Blog', 'Community'])}<div class="search"><input placeholder="Search docs"></div></header>
<div class="layout"><aside class="sidebar"><ul><li><a>Getting started</a></li><li><a>Installation</a></li><li><a>Working with streams</a></li><li><a>Buffers</a></li><li><a>Events</a></li></ul></aside>
<main id="content"><nav class="breadcrumbs" aria-label="Breadcrumb"><ol><li><a>Docs</a></li><li><a>Guides</a></li><li>Streams</li></ol></nav>
<article class="main-page-content"><h1>${t}</h1>${renderBody(b)}
<div class="prev-next"><a class="prev" href="/buffers">Previous: Buffers</a> <a class="next" href="/events">Next: Events</a></div></article>
<aside class="metadata"><p>Found a content problem with this page? <a>Edit the page on GitHub</a>. <a>Report the content issue</a>.</p><p>This page was last modified on Jun 1, 2026 by <a>contributors</a>.</p></aside></main></div>
<footer><p>© 2026 Example Project. Code licensed under MIT.</p></footer></body></html>`);
}

// 5. Medium-style platform: div soup, follow/listen/share, claps, author bio, "More from".
{
  const t = 'What I Learned Building a Tiny House';
  const b = body(505, { paras: 10, headings: 2, quote: true });
  const p = (x) => {
    if (x.type === 'h') return `<h2 class="pw-post-body-paragraph ki kj"><span>${esc(x.text)}</span></h2>`;
    if (x.type === 'quote') return `<blockquote class="ns nt nu"><p class="nv nw">${esc(x.text)}</p></blockquote>`;
    // Words split across spans with no whitespace in between.
    const words = esc(x.text).split(' ');
    const mid = Math.floor(words.length / 2);
    return `<p class="pw-post-body-paragraph ni nj fr nk b nl"><span class="a">${words.slice(0, mid).join(' ')}</span><span class="b">${words.slice(mid).join(' ')}</span></p>`;
  };
  add('medium-style', t, b, `${head(`${t} | by Alex Kim | Medium`, `<meta property="og:site_name" content="Medium"><meta name="author" content="Alex Kim">`)}
<body><div id="root"><div class="a b c"><div class="l"><a href="/">Medium</a><div class="ag"><a>Sign up</a><a>Sign in</a></div></div>
<article><div class="m"><div class="fr"><h1 class="pw-post-title">${t}</h1>
<div class="pw-author"><a>Alex Kim</a><span>·</span><button>Follow</button></div><div><span>8 min read</span><span>·</span><span>Jan 12, 2026</span></div>
<div class="pw-multi-vote-count"><button>1.2K</button></div><div><button>Listen</button><button>Share</button></div>
<section>${b.map(p).join('\n')}</section></div></div>
<div class="footer-actions"><button>1.2K</button><button>34</button></div>
<div class="author-card about-author"><h2>Written by Alex Kim</h2><p>2.1K Followers</p><p>Writer, builder and occasional runner. I write about small spaces and big ideas.</p><button>Follow</button></div>
<div class="more-from"><h2>More from Alex Kim</h2><div><a><h2>Why I sold my car</h2></a><a><h2>A year without a phone</h2></a></div></div>
<div class="recommended"><h2>Recommended from Medium</h2><a><h2>The best desk setups of 2026</h2></a></div>
</article></div></div><script src="/main.js"></script></body></html>`);
}

// 6. Cookie consent heavy page (OneTrust style banner + modal dialog).
{
  const t = 'The Science of Sourdough';
  const b = body(606, { paras: 8, headings: 2 });
  add('cookie-banner', t, b, `${head(t)}
<body><div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" class="otFlat"><div id="onetrust-policy"><p id="onetrust-policy-text">We and our partners store and access information on your device, such as cookies, and process personal data, such as unique identifiers and standard information sent by a device for personalised ads and content, ad and content measurement, and audience insights, as well as to develop and improve products. With your permission we and our partners may use precise geolocation data and identification through device scanning.</p></div><button id="onetrust-accept-btn-handler">I Accept</button></div>
<div id="onetrust-pc-sdk" class="otPcCenter" role="dialog" aria-modal="true"><h2>Privacy Preference Center</h2><p>When you visit any website, it may store or retrieve information on your browser, mostly in the form of cookies. This information might be about you, your preferences or your device and is mostly used to make the site work as you expect it to.</p></div></div>
<header><a href="/">Bread Science</a></header>
<div class="container"><article><h1>${t}</h1>${renderBody(b)}</article></div>
<footer><a>Cookie settings</a> <a>Privacy policy</a></footer></body></html>`);
}

// 7. Long comment section that outweighs the article (Disqus-like).
{
  const t = 'Why Night Trains Are Coming Back';
  const b = body(707, { paras: 8, headings: 2 });
  const g = makeText(7070);
  const comments = Array.from({ length: 12 }, (_, i) => `<li class="post"><div class="post-content"><div class="post-byline"><span class="author">user${i}</span> · ${i + 1} hours ago</div><div class="post-message"><p>${esc(g.paragraph(3))}</p></div><div class="post-menu"><a>Reply</a> <a>Share ›</a></div></div></li>`).join('');
  add('comments-heavy', t, b, `${head(t)}
<body><header>${siteNav(['Travel', 'Rail', 'Opinion'])}</header>
<div class="wrapper"><div class="article-content"><h1>${t}</h1><p class="dateline">Published 3 hours ago</p>${renderBody(b)}</div>
<section id="comments" class="comments"><h2>Comments (128)</h2><div id="disqus_thread"><ul id="post-list">${comments}</ul></div></section></div>
<footer><p>Rail Weekly © 2026</p></footer></body></html>`);
}

// 8. Substack-style newsletter post.
{
  const t = 'The Quiet Economics of Libraries';
  const b = body(808, { paras: 9, headings: 2, list: true });
  add('substack-style', t, b, `${head(`${t} - by Jo Park - Civic Notes`, `<meta property="og:title" content="${t}"><meta property="og:site_name" content="Civic Notes">`)}
<body><div class="main-menu"><a class="navbar-title-link">Civic Notes</a><button class="subscribe-btn">Subscribe</button><button>Sign in</button></div>
<div class="container"><article class="typography newsletter-post post"><div class="post-header"><h1 class="post-title">${t}</h1><h3 class="subtitle">On the hidden value of public spaces</h3>
<div class="post-meta"><a>Jo Park</a> · Feb 3, 2026</div><div class="post-ufi"><a class="like-button">412</a><a class="comment-button">37</a><a class="share-button">Share</a></div></div>
<div class="available-content"><div class="body markup">${renderBody(b.slice(0, 5))}
<div class="subscription-widget-wrap"><div class="subscription-widget"><p>Civic Notes is a reader-supported publication. To receive new posts and support my work, consider becoming a free or paid subscriber.</p><form><input type="email" placeholder="Type your email…"><button>Subscribe</button></form></div></div>
${renderBody(b.slice(5))}
<p class="button-wrapper"><a class="button primary" href="/share"><span>Share</span></a></p></div></div></article>
<div class="post-footer"><div class="post-ufi"><a>412 Likes</a> · <a>12 Restacks</a></div></div>
<div class="comments-section"><h3>Discussion about this post</h3><div class="comment"><p>Brilliant piece, thank you for writing it so clearly and with so many examples.</p></div></div></div>
<div class="footer-wrap"><p>© 2026 Jo Park</p><a>Privacy</a> ∙ <a>Terms</a> ∙ <a>Collection notice</a> <a>Start writing</a> <a>Get the app</a></div></body></html>`);
}

// 9. News page with no semantic tags: div soup, "Most read" numbered links, inline ads.
{
  const t = 'Storm Damage Repairs Begin on Coast Road';
  const b = body(909, { paras: 9, headings: 0 });
  add('news-divsoup', t, b, `${head(`${t} - Evening Post`)}
<body><div id="top"><div class="logo">Evening Post</div><div class="menu"><a>Home</a> | <a>Local</a> | <a>National</a> | <a>Weather</a> | <a>Jobs</a></div></div>
<div id="wrap"><div class="col-left"><div class="headline"><h1>${t}</h1></div><div class="story-meta">By Staff Reporter | Updated: 14:32, 5 April 2026</div>
<div class="story-body">${renderBody(b.slice(0, 3))}<div class="adBox" id="div-gpt-ad-1"><small>ADVERTISEMENT</small></div>${renderBody(b.slice(3, 6))}<div class="ad-container"><iframe src="https://ads.example/frame"></iframe></div>${renderBody(b.slice(6))}</div>
<div class="tags">Tags: <a>storm</a> <a>roads</a> <a>council</a></div></div>
<div class="col-right"><div class="most-read"><h3>Most read</h3><ol><li><a>1 Man rescued from cliff</a></li><li><a>2 School closures announced</a></li><li><a>3 New café opens on pier</a></li><li><a>4 Bin collection changes</a></li></ol></div>
<div class="promo"><a>Subscribe for £1 a week</a></div></div></div>
<div id="footer"><a>Contact us</a> <a>Advertise</a> <a>Terms</a> © Evening Post 2026</div></body></html>`);
}

// 10. Listicle with images, captions and photo credits.
{
  const t = 'Seven Quiet Beaches Worth the Detour';
  const g = makeText(1010);
  const b = [{ type: 'p', text: g.paragraph() }];
  const names = ['Sandy Cove', 'Gull Point', 'Pebble Bay', 'Long Strand', 'Heron Inlet', 'Fox Sands', 'Mill Beach'];
  names.forEach((n) => {
    b.push({ type: 'h', text: n });
    b.push({ type: 'p', text: g.paragraph() });
  });
  const html = b
    .map((x) =>
      x.type === 'h'
        ? `<h2>${esc(x.text)}</h2><figure><img src="/i/${x.text}.jpg" alt="${x.text}"><figcaption>${esc(x.text)} at low tide. Photo: Chris Doe / Travel Images</figcaption></figure>`
        : `<p>${esc(x.text)}</p>`,
    )
    .join('\n');
  add('listicle-captions', t, b, `${head(t)}<body><header>${siteNav(['Destinations', 'Guides', 'Deals'])}</header><main><article><h1>${t}</h1><div class="article-body">${html}</div><div class="deal-promo promo-box"><p>Book a coastal cottage from £59 a night. Limited offer.</p></div></article></main><footer>© 2026 Wander Mag</footer></body></html>`);
}

// 11. Ghost blog with read-next cards and a subscribe form.
{
  const t = 'Designing for Slow Software';
  const b = body(1111, { paras: 8, headings: 2, quote: true });
  add('ghost-blog', t, b, `${head(t, `<meta property="og:site_name" content="Slow Web">`)}
<body class="post-template"><div class="site-wrapper"><header class="site-header"><nav class="site-nav"><a>Home</a><a>Tag</a><a>Author</a></nav></header>
<main id="site-main" class="site-main outer"><article class="article post"><header class="article-header gh-canvas"><h1 class="article-title">${t}</h1><p class="article-excerpt">Notes on making tools that respect attention.</p>
<div class="article-byline"><a>Ivy Chen</a> <time>Mar 9, 2026</time> <span class="byline-reading-time">6 min read</span></div></header>
<section class="gh-content gh-canvas">${renderBody(b)}</section></article>
<section class="footer-cta outer"><div class="inner"><h2 class="footer-cta-title">Sign up for more like this.</h2><a class="footer-cta-button">Enter your email <span>Subscribe</span></a></div></section>
<aside class="read-more-wrap outer"><div class="read-more inner"><article class="post-card"><h2>Notes on quiet interfaces</h2><p>Some ideas about calm design and time.</p></article><article class="post-card"><h2>Why defaults matter</h2><p>Small choices shape how we work.</p></article></div></aside></main>
<footer class="site-footer outer"><section class="copyright">Slow Web © 2026</section><a>Powered by Ghost</a></footer></div></body></html>`);
}

// 12. Tech news with inline "Read more" links and an inline ad inside the body.
{
  const t = 'Chip Makers Bet on Smaller, Cooler Designs';
  const b = body(1212, { paras: 9, headings: 2 });
  const parts = b.map((x) => renderBody([x]));
  parts.splice(3, 0, '<p class="read-more"><strong>Read more:</strong> <a href="/x">The race for faster memory</a></p>');
  parts.splice(6, 0, '<div class="inline-ad ad"><p>Sponsored</p><p>Try our cloud servers free for thirty days with no card required.</p></div>');
  parts.splice(8, 0, '<p><strong>Related:</strong> <a href="/y">Inside the new fabrication plant</a></p>');
  add('tech-inline-links', t, b, `${head(t)}<body><header>${siteNav(['Tech', 'Science', 'Gadgets', 'Reviews'])}</header><main><article><header><h1>${t}</h1><p class="byline">By Ravi Patel</p></header>${parts.join('\n')}<footer><ul class="article-tags"><li><a>chips</a></li><li><a>hardware</a></li></ul><div class="social-share"><a>Share</a><a>Tweet</a></div></footer></article></main><footer>© 2026 Tech Wire</footer></body></html>`);
}

// 13. articleBody microdata, content outside <article>, schema.org JSON-LD.
{
  const t = 'A New Map of Ancient Roads';
  const b = body(1313, { paras: 8, headings: 2 });
  add('microdata', t, b, `${head(t, `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"History Today"},{"@type":"Article","headline":"${t}","author":[{"@type":"Person","name":"Dana Ruiz"}],"datePublished":"2026-02-11"}]}</script>`)}
<body><div class="page"><div class="top">${siteNav(['History', 'Archaeology', 'Podcasts'])}</div>
<div class="content" itemscope itemtype="https://schema.org/Article"><h1 itemprop="headline">${t}</h1><div class="meta">By <span itemprop="author">Dana Ruiz</span></div>
<div class="promo-strip">Subscribe to History Today magazine and get a free tote bag.</div>
<div itemprop="articleBody">${renderBody(b)}</div>
<div class="share">Share this article <a>Facebook</a> <a>X</a></div></div>
<div class="related">${relatedList('rel', 'You might also like', RELATED)}</div></div></body></html>`);
}

// 14. Old Blogger template with a layout table (sidebar column).
{
  const t = 'Restoring an Old Sailing Dinghy';
  const b = body(1414, { paras: 8, headings: 1 });
  add('table-layout', t, b, `${head(t)}<body><table width="100%" cellpadding="0" cellspacing="0"><tr><td colspan="2" class="header"><h1 class="blog-title"><a href="/">Messing About in Boats</a></h1></td></tr>
<tr><td class="main" valign="top"><div class="post"><h3 class="post-title">${t}</h3><div class="post-body">${renderBody(b)}</div>
<div class="post-footer">Posted by Tom at 9:41 PM | <a>3 comments</a> | <a>Email This</a> <a>BlogThis!</a> <a>Share to Twitter</a></div></div></td>
<td class="sidebar" valign="top" width="200"><h2>Blog Archive</h2><ul><li><a>2026 (12)</a></li><li><a>2025 (31)</a></li></ul><h2>About Me</h2><p>Tom. Retired teacher who likes boats and tea.</p><h2>Followers</h2></td></tr></table></body></html>`);
}

// 15. Poetry page: verse with line breaks.
{
  const t = 'Low Tide at Evening';
  const stanzas = [
    ['The water leaves the harbour slow,', 'and boats lie down upon their sides,', 'the gulls know where the small fish go,', 'and patient mud keeps what it hides.'],
    ['A child is walking on the sand,', 'her shadow longer than the pier,', 'she holds a shell in either hand', 'and listens for the sea to hear.'],
    ['The lights come on along the bay,', 'the cold comes in before the tide,', 'and all the colours of the day', 'go quiet on the other side.'],
  ];
  const g = makeText(1515);
  const intro = g.paragraph(4);
  const outro = g.paragraph(5);
  const b = [{ type: 'p', text: intro }, ...stanzas.map((s) => ({ type: 'verse', text: s.join(' ') })), { type: 'p', text: outro }, { type: 'p', text: g.paragraph(4) }];
  add('poem-verse', t, b, `${head(t)}<body><header>${siteNav(['Poems', 'Poets', 'Essays'])}</header><main><article class="poem"><h1>${t}</h1><p>${esc(intro)}</p><div class="poem-body">${stanzas.map((s) => `<p>${s.map(esc).join('<br>\n')}</p>`).join('\n')}</div><p>${esc(outro)}</p><p>${esc(b[b.length - 1].text)}</p></article></main><footer>Poetry Corner © 2026</footer></body></html>`);
}

// 16. Hidden elements: display:none, aria-hidden, [hidden], screen-reader text.
{
  const t = 'How Bees Find Their Way Home';
  const b = body(1616, { paras: 8, headings: 2 });
  const parts = b.map((x) => renderBody([x]));
  parts.splice(2, 0, '<div style="display: none">Hidden tracking text for search engines about cheap flights and hotels.</div>');
  parts.splice(4, 0, '<div aria-hidden="true" class="decor">Decorative repeated heading text that should not be read</div>');
  parts.splice(6, 0, '<p hidden>This paragraph is hidden from everyone and should never appear.</p>');
  add('hidden-elements', t, b, `${head(t)}<body><header>${siteNav(['Nature', 'Science', 'Garden'])}</header><main><article><h1>${t}</h1>${parts.join('\n').replace('</p>', ' <span class="sr-only">(opens in a new window)</span></p>')}</article></main><div class="modal popup" id="exit-intent"><p>Wait! Before you go, get 20% off your first order.</p></div><footer>© 2026 Nature Notes</footer></body></html>`);
}

// 17. Long-form magazine piece: pull quotes, footnotes with back links, endnotes.
{
  const t = 'The Cartographers of Fog';
  const b = body(1717, { paras: 11, headings: 2, quote: true });
  let n = 0;
  const html = b
    .map((x) => {
      if (x.type !== 'p') return renderBody([x]);
      n++;
      const fn = n % 3 === 0 ? `<sup><a href="#fn${n}" id="r${n}" class="footnote-ref">${n}</a></sup>` : '';
      return `<p>${esc(x.text).replace(/\.$/, `.${fn}`)}</p>`;
    })
    .join('\n');
  add('longform-footnotes', t, b, `${head(t)}<body><header>${siteNav(['Features', 'Fiction', 'Archive', 'Subscribe'])}</header><main><article class="feature"><h1>${t}</h1><p class="byline">By Elena Varga</p>
${html.replace(/(<p>[^<]{40,}?\. )/, '$1').replace('</p>\n<h2', '</p>\n<aside class="pullquote"><p>The fog does not hide the land, it only changes the question.</p></aside>\n<h2')}
<section class="footnotes" role="doc-endnotes"><hr><ol><li id="fn3"><p>A survey from 1911, now lost. <a href="#r3" class="footnote-back" role="doc-backlink">↩︎</a></p></li><li id="fn6"><p>See the harbour archive. <a href="#r6" role="doc-backlink">↩︎</a></p></li></ol></section>
<div class="author-bio"><p>Elena Varga is a writer based in Lisbon. Her last book was about lighthouses.</p></div></article></main><footer>© 2026 Long Reads Quarterly</footer></body></html>`);
}

// 18. News article with edge boilerplate lines inside the article body.
{
  const t = 'Volunteers Plant Ten Thousand Trees';
  const b = body(1818, { paras: 8, headings: 1, list: true });
  add('edge-boilerplate', t, b, `${head(t)}<body><header>${siteNav(['Local', 'Environment', 'Sport'])}</header><main><article><h1>${t}</h1><div class="body">
<p>Share this article</p><p>Updated 3 hours ago</p><p>By Hana Sato</p>
${renderBody(b)}
<p>Photo: Lee Wong / Green News</p><p>Follow us on Facebook and Instagram for more local stories.</p><p>Sign up for our weekly environment newsletter.</p><p>© 2026 Green News Ltd. All rights reserved.</p></div></article></main><footer>Green News</footer></body></html>`);
}

// 19. University news with breadcrumb, tags line, contact box and a video embed.
{
  const t = 'Students Build a Solar Boat';
  const b = body(1919, { paras: 8, headings: 2 });
  const parts = b.map((x) => renderBody([x]));
  parts.splice(3, 0, '<div class="video-embed"><iframe src="https://video.example/embed/123" title="Solar boat video"></iframe><p class="caption-credit">Video: University Media</p></div>');
  add('university-news', t, b, `${head(t)}<body><div class="utility-bar"><a>Students</a> <a>Staff</a> <a>Alumni</a> <a>Give</a></div><header>${siteNav(['Study', 'Research', 'News', 'About'])}</header>
<div class="breadcrumb"><a>Home</a> › <a>News</a> › <span>${t}</span></div>
<main><div class="news-article"><h1>${t}</h1><div class="news-date">12 May 2026</div>${parts.join('\n')}<p class="tags">Tags: engineering, students, energy</p></div>
<div class="contact-box sidebar"><h3>Media contact</h3><p>Press Office, press@uni.example, +44 1234 567890</p></div></main>
<footer><div class="footer-links"><a>Accessibility</a> <a>Freedom of information</a> <a>Privacy</a></div><p>© 2026 University of Example</p></footer></body></html>`);
}

// 20. Spanish news page with "Publicidad" labels, "Lee también" links and a Spanish cookie banner.
{
  const t = 'El puerto estrena un paseo junto al mar';
  const b = body(2020, { paras: 8, headings: 2, lang: ES });
  const parts = b.map((x) => renderBody([x]));
  parts.splice(2, 0, '<div class="publicidad ad"><span>Publicidad</span></div>');
  parts.splice(5, 0, '<p class="lee-tambien"><strong>Lee también:</strong> <a href="/z">El tiempo para el fin de semana</a></p>');
  add('spanish-news', t, b, `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${t} | Diario del Sur</title><meta property="og:site_name" content="Diario del Sur"></head>
<body><div class="cookies-aviso" id="cookie-notice">Utilizamos cookies propias y de terceros para mejorar nuestros servicios. Si continúa navegando, consideramos que acepta su uso. <a>Más información</a> <button>Aceptar</button></div>
<header><nav><a>Portada</a> <a>Local</a> <a>Deportes</a> <a>Opinión</a></nav></header>
<main><article><h1>${t}</h1><p class="autor">Por Lucía Gómez</p>${parts.join('\n')}<div class="compartir share"><a>Compartir en Facebook</a> <a>Compartir en X</a></div></article></main>
<footer><p>© 2026 Diario del Sur. Todos los derechos reservados.</p></footer></body></html>`);
}

/** Reference words for a page: headings, paragraphs, list items, quotes, verse and skip markers. */
export function referenceText(page) {
  return [...page.blocks.map((b) => b.text), ...page.extraRef].join('\n');
}

/** Words of the visible page clutter, for checking none of them leak in. */
export const CLUTTER_SNIPPETS = {
  'news-ads': ['mattresses', 'insurance', 'morning briefing', 'Ten surprising facts', 'Storm warning', 'We use cookies', 'Share on Facebook'],
  'wordpress-blog': ['Share this', 'Planting garlic', 'blight resistant', 'Recent Posts', 'Leave a Reply', 'Proudly powered'],
  wikipedia: ['Log in', 'View history', 'Jump to navigation', 'For other uses', 'Marine Journal', 'Wikimedia Commons', 'Extant Carnivora', 'Earless seals', 'Creative Commons', 'edit'],
  docs: ['Getting started', 'Search docs', 'Previous: Buffers', 'content problem', 'licensed under MIT'],
  'medium-style': ['Sign up', 'Follow', '1.2K', 'Listen', '2.1K Followers', 'Why I sold my car', 'Recommended from Medium', '8 min read'],
  'cookie-banner': ['partners store', 'Privacy Preference Center', 'I Accept', 'Cookie settings'],
  'comments-heavy': ['Comments (128)', 'user1', 'Reply', 'Rail Weekly'],
  'substack-style': ['reader-supported', 'Type your email', 'Restacks', 'Discussion about this post', 'Brilliant piece', 'Get the app'],
  'news-divsoup': ['ADVERTISEMENT', 'Man rescued', 'Subscribe for', 'Contact us', 'Tags:'],
  'listicle-captions': ['Photo: Chris Doe', 'low tide', 'cottage'],
  'ghost-blog': ['Sign up for more', 'Notes on quiet interfaces', 'Powered by Ghost', '6 min read'],
  'tech-inline-links': ['Read more', 'race for faster memory', 'cloud servers', 'Inside the new fabrication', 'Tweet'],
  microdata: ['tote bag', 'Share this article', 'You might also like', 'Ten surprising facts'],
  'table-layout': ['Blog Archive', 'Retired teacher', 'BlogThis', 'Messing About'],
  'poem-verse': ['Poetry Corner'],
  'hidden-elements': ['cheap flights', 'Decorative repeated', 'hidden from everyone', 'opens in a new window', 'Before you go'],
  'longform-footnotes': ['The fog does not hide', 'A survey from 1911', 'harbour archive', 'Elena Varga is a writer', '↩'],
  'edge-boilerplate': ['Share this article', 'Updated 3 hours ago', 'Photo: Lee Wong', 'Follow us', 'Sign up for our weekly', 'All rights reserved'],
  'university-news': ['Alumni', 'Media contact', 'Freedom of information', 'Video: University Media', 'Tags:'],
  'spanish-news': ['Utilizamos cookies', 'Publicidad', 'Lee también', 'Compartir', 'Todos los derechos'],
};

export default pages;
