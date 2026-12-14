/* Builds ./dist for deployment with fully clean URLs (no .html anywhere).
   - copies every file as-is (SOURCE files are never modified)
   - strips ".html" from internal links in the dist copies
   - writes <page>/index.html for every page so /schedule serves cleanly
   - bakes the admin-set Default Share Image (og:image) into every page
   - PRE-RENDERS the blog index and each published blog post as static HTML
   Publish Directory = dist, Build Command = npm run build. */
const fs = require("fs"), path = require("path"), https = require("https");
const SKIP = new Set(["dist","node_modules",".git",".github","build.cjs","package.json","package-lock.json","render.yaml","README.md","SUPABASE-SETUP.md","ANALYTICS-SEO.md",".DS_Store","scripts","api","supabase"]);
const CLEAN_SKIP = new Set(["index.html","404.html","post.html"]); // keep these flat

/* Public anon key — read-only via RLS (same values as config.js). Used ONLY to
   read the default share image + published blog posts at build time. No secrets. */
const SB_URL = "https://uyzvmrbjlzafpwpamjwa.supabase.co";
const SB_KEY = "sb_publishable_HPXuZiYMaOHhuXiZ6SONBg_hy6X3_ce";
const OG_FALLBACK = "https://punchpgh.com/assets/punch-pittsburgh-41.webp";

/* Generic defensive GET against Supabase REST. NEVER throws — resolves null on
   any failure so a Supabase hiccup can never take down the deploy. */
function sbGet(pathAndQuery){
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if(!done){ done = true; resolve(v); } };
    try{
      const req = https.get(SB_URL + pathAndQuery, { headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY } }, res => {
        let body = "";
        res.on("data", c => body += c);
        res.on("end", () => { try{ finish(JSON.parse(body)); }catch{ finish(null); } });
      });
      req.on("error", () => finish(null));
      req.setTimeout(10000, () => { req.destroy(); finish(null); });
    }catch{ finish(null); }
  });
}
async function getDefaultOgImage(){
  const j = await sbGet("/rest/v1/site_settings?key=eq.og_image_url&select=value");
  const u = j && j[0] && j[0].value && j[0].value.url;
  return (typeof u === "string" && /^https?:\/\//.test(u)) ? u : null;
}
async function getPublishedPosts(){
  const j = await sbGet("/rest/v1/blog_posts?published=eq.true&select=slug,title,topic,excerpt,body,image_url,created_at&order=created_at.desc&limit=200");
  // Do not deploy an empty blog because the data API was temporarily unavailable.
  // Failing the build preserves the previous live deployment and its indexed posts.
  if (!Array.isArray(j)) throw new Error("Published blog posts could not be loaded; stopping build to protect article pages.");
  return j.filter(p => p && p.slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(p.slug)));
}

/* ---- render helpers (ported to match post.html exactly) ---- */
const esc = s => String(s==null?"":s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const when = d => { try{ return new Date(d).toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"}); }catch{ return ""; } };
const whenShort = d => { try{ return new Date(d).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"}); }catch{ return ""; } };
const optimizedLocalImage = url => String(url||"").replace(/^(\/assets\/[^?#]+)\.(?:png|jpe?g)([?#].*)?$/i,"$1.webp$2");
function md(src){
  let t = esc(src);
  t = t.replace(/^### (.*)$/gm,"<h3>$1</h3>").replace(/^## (.*)$/gm,"<h2>$1</h2>");
  t = t.replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>").replace(/(^|[^*])\*([^*\n]+)\*/g,"$1<em>$2</em>");
  // Render human-reviewed source citations as actual, safe outbound links.
  // Text was HTML-escaped above; only HTTP(S) URLs can become anchors.
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_all, label, url) =>
    '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>'
  );
  const lines = t.split(/\n/); let out=[], inList=false, para=[];
  const flush=()=>{ if(para.length){ out.push("<p>"+para.join(" ")+"</p>"); para=[]; } };
  for (const ln of lines){
    const s = ln.trim();
    if (/^<h[23]>/.test(s)){ flush(); if(inList){out.push("</ul>");inList=false;} out.push(s); }
    else if (/^[-*] /.test(s)){ flush(); if(!inList){out.push("<ul>");inList=true;} out.push("<li>"+s.slice(2)+"</li>"); }
    else if (!s){ flush(); if(inList){out.push("</ul>");inList=false;} }
    else para.push(s);
  }
  flush(); if(inList) out.push("</ul>");
  return out.join("");
}
function bakeOg(html, url){
  if(!url) return html;
  const v = url.replace(/"/g, "&quot;");
  return html
    .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/g, "$1" + v + "$2")
    .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/g, "$1" + v + "$2");
}
function blogCardHtml(p){
  const imageUrl = optimizedLocalImage(p.image_url);
  const media = imageUrl
    ? `<img src="${esc(imageUrl)}" alt="${esc(p.title)}" loading="lazy">`
    : `<span>Punch</span>`;
  return `<a class="bpost" href="/blog/${encodeURIComponent(p.slug)}" style="text-decoration:none">
    <div class="bpost-media">${media}</div>
    <div class="bpost-body">
      <div class="bpost-topic">${esc(p.topic)}</div>
      <div class="bpost-title">${esc(p.title)}</div>
      <p class="bpost-ex">${esc(p.excerpt||"")}</p>
      <div class="bpost-date">${whenShort(p.created_at)}</div>
      <div class="bpost-link">Read More →</div>
    </div></a>`;
}
function prerenderBlogIndex(html, posts){
  if(!posts.length) return html;
  const cards = '<div class="blog-grid">' + posts.slice(0,30).map(blogCardHtml).join("") + '</div>';
  const ld = {"@context":"https://schema.org","@type":"Blog","name":"Punch Boxing & Fitness Blog",
    "url":"https://punchpgh.com/blog-events",
    "blogPost":posts.slice(0,10).map(p=>({"@type":"BlogPosting","headline":p.title,
      "url":"https://punchpgh.com/blog/"+encodeURIComponent(p.slug),"datePublished":p.created_at,
      "description":p.excerpt||"","author":{"@type":"Organization","name":"Punch Boxing & Fitness"}}))};
  return html
    .replace(/<div id="blog-root">[\s\S]*?<\/div><\/div>\s*<\/div>/,
      `<div id="blog-root">${cards}</div></div>\n  </div>`)
    .replace("</head>", `<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head>`);
}

/* One relevant internal service link gives articles a useful path back to PUNCH. */
function blogRelatedService(topic){
  if (/nutrition/i.test(topic||"")) return { href:"/nutrition-coaching", label:"Explore nutrition coaching at PUNCH" };
  if (/parkinson|senior/i.test(topic||"")) return { href:"/senior-fitness-and-boxing-pittsburgh", label:"Explore senior fitness and Parkinson's boxing" };
  if (/comparison|vs /i.test(topic||"")) return { href:"/classes", label:"Explore our boxing and strength classes" };
  return { href:"/boxing-fitness-pittsburgh", label:"Learn about non-contact boxing fitness at PUNCH" };
}

/* full static page for a single blog post */
function blogPageHtml(p, ogFallback){
  const title = esc(p.title) + " | Punch Boxing &amp; Fitness";
  const desc = esc(p.excerpt || (p.title + " — Punch Boxing & Fitness, South Hills Pittsburgh."));
  const url = "https://punchpgh.com/blog/" + encodeURIComponent(p.slug);
  const img = optimizedLocalImage(p.image_url || ogFallback || OG_FALLBACK);
  const imgEsc = esc(img);
  const related = blogRelatedService(p.topic);
  const breadcrumb = {"@context":"https://schema.org","@type":"BreadcrumbList",
    "itemListElement":[
      {"@type":"ListItem","position":1,"name":"Home","item":"https://punchpgh.com/"},
      {"@type":"ListItem","position":2,"name":"Blog","item":"https://punchpgh.com/blog-events"},
      {"@type":"ListItem","position":3,"name":p.title,"item":url}
    ]};
  const ld = {"@context":"https://schema.org","@type":"BlogPosting","headline":p.title,
    "datePublished":p.created_at,"description":p.excerpt||"","image":img,"url":url,
    "mainEntityOfPage":url,"author":{"@type":"Organization","name":"Punch Boxing & Fitness"},
    "publisher":{"@type":"Organization","name":"Punch Boxing & Fitness","logo":{"@type":"ImageObject","url":"https://punchpgh.com/assets/punch-logo-1.png"}}};
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg" />
<link rel="apple-touch-icon" href="/assets/favicon.svg" />
<title>${title}</title>
<meta name="description" content="${desc}" />
<link rel="canonical" href="${url}" />
<meta name="robots" content="index, follow" />
<meta property="og:type" content="article" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${desc}" />
<meta property="og:image" content="${imgEsc}" />
<meta property="og:url" content="${url}" />
<meta property="og:site_name" content="Punch Boxing & Fitness" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${title}" />
<meta name="twitter:description" content="${desc}" />
<meta name="twitter:image" content="${imgEsc}" />
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script type="application/ld+json">${JSON.stringify(breadcrumb)}</script>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-K4PVZXT');</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-DPFH9GHL6N"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-DPFH9GHL6N');</script>
<link rel="stylesheet" href="/punch.css" />
<script src="/nav.js" defer></script>
</head>
<body>
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-K4PVZXT" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<div id="plp">
  <div class="s" style="padding-top:60px">
    <div class="si">
      <div id="post-root" style="max-width:760px;margin:0 auto">
        <div class="bpost-topic" style="margin-bottom:12px">${esc(p.topic)}</div>
        <h1 class="h2" style="font-size:clamp(34px,5vw,54px);margin-bottom:10px">${esc(p.title)}</h1>
        <div class="bpost-date" style="margin-bottom:26px">${when(p.created_at)}</div>
        ${p.image_url ? `<img src="${esc(optimizedLocalImage(p.image_url))}" alt="${esc(p.title)}" loading="lazy" decoding="async" style="width:100%;border-radius:14px;margin-bottom:28px">` : ""}
        <div class="article">${md(p.body)}</div>
        <p class="bpost-related" style="margin-top:30px;padding:18px 22px;background:#f5f5f5;border-left:4px solid #D92B2B;border-radius:8px">
          <strong>Train with PUNCH in Pittsburgh's South Hills:</strong>
          <a href="${related.href}">${esc(related.label)} &rarr;</a>
        </p>
      </div>
      <div style="max-width:760px;margin:44px auto 0;text-align:center">
        <a href="/blog-events" class="btn-dark">&larr; All Posts</a>
      </div>
    </div>
  </div>
  <div class="final">
    <span class="lbl" style="color:rgba(255,255,255,.6)">Ready to Train?</span>
    <div class="final-title">Your First Class Is Free.</div>
    <div class="final-sub">Come try it in person — no experience needed, all levels welcome.</div>
    <div class="final-btns">
      <a href="https://punchpgh.pushpress.com/landing/plans/plan_c63218daed254b" class="btn-wht" target="_blank" rel="noopener">Claim My Free Class</a>
      <a href="/membership-options" class="btn-ghost-w">See Memberships</a>
    </div>
  </div>
</div>
</body>
</html>`;
}

(async function main(){
  const ogUrl = await getDefaultOgImage();
  const posts = await getPublishedPosts();

  fs.rmSync("dist", { recursive: true, force: true });
  fs.mkdirSync("dist", { recursive: true });

  // 1) copy everything into dist
  (function copy(src, dest){
    for (const e of fs.readdirSync(src, { withFileTypes: true })){
      if (src === "." && SKIP.has(e.name)) continue;
      const s = path.join(src, e.name), d = path.join(dest, e.name);
      if (e.isDirectory()){ fs.mkdirSync(d, { recursive: true }); copy(s, d); }
      else fs.copyFileSync(s, d);
    }
  })(".", "dist");

  // 2) strip ".html" from internal links in the dist copies (source files untouched)
  function clean(html){
    return html
      .replace(/href="\/([a-z0-9-]+)\.html(#[a-z0-9-]*)?"/g, 'href="/$1$2"')
      .replace(/href='\/([a-z0-9-]+)\.html(#[a-z0-9-]*)?'/g, "href='/$1$2'");
  }
  for (const f of fs.readdirSync("dist")){
    if (f.endsWith(".html")){
      const p = path.join("dist", f);
      fs.writeFileSync(p, clean(fs.readFileSync(p, "utf8")));
    }
  }
  if (fs.existsSync("dist/nav.js")){
    fs.writeFileSync("dist/nav.js", clean(fs.readFileSync("dist/nav.js","utf8")));
  }

  // 3) write <page>/index.html for every page -> clean directory URLs
  for (const f of fs.readdirSync("dist")){
    if (f.endsWith(".html") && !CLEAN_SKIP.has(f)){
      const slug = f.replace(/\.html$/,"");
      fs.mkdirSync(path.join("dist", slug), { recursive: true });
      fs.copyFileSync(path.join("dist", f), path.join("dist", slug, "index.html"));
    }
  }

  // 4) bake the admin-set default share image into EVERY existing page (skipped if unset)
  if (ogUrl){
    (function walk(dir){
      for (const e of fs.readdirSync(dir, { withFileTypes: true })){
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".html")) fs.writeFileSync(p, bakeOg(fs.readFileSync(p, "utf8"), ogUrl));
      }
    })("dist");
    console.log("Default share image applied to all pages:", ogUrl);
  } else {
    console.log("No default share image set — kept per-page og:image.");
  }

  // 5) PRE-RENDER blog listing into both flat and clean URL copies.
  if (posts.length){
    for (const blogIndex of ["dist/blog-events.html", "dist/blog-events/index.html"]){
      if (fs.existsSync(blogIndex)){
        const html = fs.readFileSync(blogIndex, "utf8");
        fs.writeFileSync(blogIndex, prerenderBlogIndex(html, posts));
      }
    }
    console.log("Pre-rendered blog index with", Math.min(posts.length,30), "posts");
  }

  // 6) PRE-RENDER each published blog post -> /blog/<slug>/index.html
  const blogSlugs = [];
  for (const p of posts){
    try{
      const dir = path.join("dist", "blog", String(p.slug));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "index.html"), blogPageHtml(p, ogUrl));
      blogSlugs.push(p.slug);
    }catch(e){ /* skip a bad post, never fail the build */ }
  }
  console.log("Pre-rendered blog posts:", blogSlugs.length);

  // 7) Load the single reusable tour/newsletter component on every HTML page.
  // Inject after article prerendering so individual /blog/<slug> pages get it too.
  // The component itself inserts immediately above the footer and prevents duplicates.
  (function addSitewideTour(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      if(entry.isDirectory()){addSitewideTour(file);continue;}
      if(!entry.name.endsWith(".html"))continue;
      let html=fs.readFileSync(file,"utf8");
      if(!html.includes('href="https://punchpgh.com/links"') && !html.includes('src="/tour-newsletter.js"') && html.includes("</body>")){
        html=html.replace("</body>",'<script src="/tour-newsletter.js" defer></script>\n</body>');
        fs.writeFileSync(file,html);
      }
    }
  })("dist");

  // 8) add blog posts to sitemap.xml (if present)
  const smPath = "dist/sitemap.xml";
  if (blogSlugs.length && fs.existsSync(smPath)){
    let sm = fs.readFileSync(smPath, "utf8");
    const today = new Date().toISOString().slice(0,10);
    const entries = posts.filter(p => blogSlugs.includes(p.slug)).map(p => {
      const parsed = p.created_at ? new Date(p.created_at) : null;
      const lm = (parsed && !Number.isNaN(parsed.getTime())) ? parsed.toISOString().slice(0,10) : today;
      return `  <url><loc>https://punchpgh.com/blog/${encodeURIComponent(p.slug)}</loc><lastmod>${lm}</lastmod></url>`;
    }).join("\n");
    if (sm.includes("</urlset>")){
      // The listing changes whenever a new published post appears.
      const latest = posts[0] && posts[0].created_at && !Number.isNaN(new Date(posts[0].created_at).getTime())
        ? new Date(posts[0].created_at).toISOString().slice(0,10) : today;
      sm = sm.replace(/(<loc>https:\/\/punchpgh\.com\/blog-events<\/loc><lastmod>)[^<]+(<\/lastmod>)/,
        (_all, prefix, suffix) => prefix + latest + suffix);
      sm = sm.replace("</urlset>", entries + "\n</urlset>");
      fs.writeFileSync(smPath, sm);
      console.log("Added", blogSlugs.length, "blog URLs to sitemap.xml");
    }
  }

  console.log("Built ./dist — all internal links clean, blog prerendered, directory URLs generated");
})();
