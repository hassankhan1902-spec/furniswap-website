#!/usr/bin/env bash
# Builds the SEO landing pages and guides from tools/pages/*.sh into the site root.
# Usage (Git Bash):  bash tools/build-pages.sh
# Each source file sets: SLUG TITLE DESC H1 LEAD CRUMB KIND (service|guide) WA_TEXT
# IMAGES (array of "file|alt"), BODY (HTML), FAQ (array of "question|answer"), and
# for guides PUBLISHED (YYYY-MM-DD). Keep FAQ text free of double quotes and HTML.
set -euo pipefail
cd "$(dirname "$0")/.."
SITE="https://furniswap.pk"
# Bump this whenever a catalogue photo changes, so browsers fetch the new file instead of a saved copy.
export IMG_V="20261208"
WA_NUM="923181955181"
# Microsoft Clarity project ID (heatmaps and session recordings). Leave empty to leave Clarity off.
CLARITY_ID="zmrr7ueqyv"
# llms.txt entries, collected while the pages are built
declare -A LLMS=( [service]="" [hub]="" [guide]="" [design]="" )
clarity_snippet() {
  [[ -z "$CLARITY_ID" ]] && return 0
  printf '%s' "<script>(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src=\"https://www.clarity.ms/tag/\"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,\"clarity\",\"script\",\"$CLARITY_ID\");</script>"
}

esc() { local s="$1"; s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"; printf '%s' "$s"; }
urlenc() { local s="$1" out="" c i; for ((i=0;i<${#s};i++)); do c="${s:i:1}"; case "$c" in [a-zA-Z0-9.~_-]) out+="$c";; ' ') out+="%20";; *) out+=$(printf '%%%02X' "'$c");; esac; done; printf '%s' "$out"; }

# Links shown in every page footer (internal linking between the pages)
FOOTER_LINKS='
  <a href="/">Home</a>
  <a href="/furniture-exchange-islamabad">Furniture exchange Islamabad</a>
  <a href="/furniture-exchange-rawalpindi">Furniture exchange Rawalpindi</a>
  <a href="/how-furniture-exchange-works">How furniture exchange works</a>
  <a href="/sell-old-furniture-islamabad">Sell old furniture</a>
  <a href="/sofa-exchange">Sofa exchange</a>
  <a href="/bed-exchange">Bed exchange</a>
  <a href="/dining-table-exchange">Dining table exchange</a>
  <a href="/purana-furniture">Purana furniture</a>
  <a href="/furniswap-catalogue">All 46 designs</a>
  <a href="/guides/">Guides</a>
  <a href="/privacy">Privacy</a>'

build() {
  local src="$1"
  unset SLUG TITLE DESC H1 LEAD CRUMB KIND WA_TEXT BODY PUBLISHED LANG_ATTR PARENT_NAME PARENT_URL URL_PATH MAIN_IMG MAIN_W MAIN_H HERO CTA_LABEL
  IMAGES=(); FAQ=()
  LANG_ATTR="en"
  # shellcheck disable=SC1090
  source "$src"
  # URL_PATH overrides the public path (e.g. guides/index.html is served at /guides/)
  local url="$SITE/${URL_PATH-$SLUG}" out="$SLUG.html"
  mkdir -p "$(dirname "$out")"
  # The "(from: …)" tag tells the team which page each WhatsApp lead came from
  local page_tag="${URL_PATH-$SLUG}"; page_tag="${page_tag%/index}"; page_tag="${page_tag%/}"
  local wa="https://wa.me/$WA_NUM?text=$(urlenc "$WA_TEXT (from: $page_tag)")"
  LLMS[$KIND]+="- [$H1]($url): $DESC"$'\n'

  # --- images
  local imgs="" first_img="$SITE/resources/og-image.jpg"
  if ((${#IMAGES[@]})); then
    first_img="$SITE/catalogue/img/${IMAGES[0]%%|*}"
    imgs='<div class="gallery">'
    for it in "${IMAGES[@]}"; do
      imgs+="<figure><img src=\"/catalogue/img/${it%%|*}?v=$IMG_V\" alt=\"$(esc "${it#*|}")\" loading=\"lazy\" decoding=\"async\"><figcaption>$(esc "${it#*|}")</figcaption></figure>"
    done
    imgs+='</div>'
  fi
  # Design pages: their own photo is the main image and the social preview
  local og_img="$SITE/resources/og-image.jpg" og_w=1200 og_h=630
  if [[ -n "${MAIN_IMG:-}" ]]; then first_img="$SITE/$MAIN_IMG"; og_img="$first_img"; og_w="$MAIN_W"; og_h="$MAIN_H"; fi
  local cta_label="${CTA_LABEL:-Send photos on WhatsApp}"

  # --- FAQ (visible + JSON-LD built from the same text)
  local faq_html="" faq_ld="" sep=""
  if ((${#FAQ[@]})); then
    faq_html='<section class="faq"><h2>Common questions</h2>'
    for f in "${FAQ[@]}"; do
      local q="${f%%|*}" a="${f#*|}"
      faq_html+="<details><summary>$(esc "$q")</summary><p>$(esc "$a")</p></details>"
      faq_ld+="$sep{\"@type\":\"Question\",\"name\":\"$q\",\"acceptedAnswer\":{\"@type\":\"Answer\",\"text\":\"$a\"}}"
      sep=","
    done
    faq_html+='</section>'
  fi

  # --- breadcrumbs
  local crumbs_ld="{\"@type\":\"ListItem\",\"position\":1,\"name\":\"Home\",\"item\":\"$SITE/\"}"
  local crumbs_html="<a href=\"/\">Home</a>"
  local pos=2
  if [[ -n "${PARENT_NAME:-}" ]]; then
    crumbs_ld+=",{\"@type\":\"ListItem\",\"position\":2,\"name\":\"$PARENT_NAME\",\"item\":\"$SITE/$PARENT_URL\"}"
    crumbs_html+=" / <a href=\"/$PARENT_URL\">$(esc "$PARENT_NAME")</a>"
    pos=3
  fi
  crumbs_ld+=",{\"@type\":\"ListItem\",\"position\":$pos,\"name\":\"$CRUMB\",\"item\":\"$url\"}"
  crumbs_html+=" / <span>$(esc "$CRUMB")</span>"

  # --- main entity
  local main_ld
  if [[ "$KIND" == "design" ]]; then
    main_ld="{\"@type\":\"ItemPage\",\"name\":\"$H1\",\"description\":\"$DESC\",\"url\":\"$url\",\"primaryImageOfPage\":{\"@type\":\"ImageObject\",\"contentUrl\":\"$first_img\",\"width\":$MAIN_W,\"height\":$MAIN_H,\"caption\":\"$H1\"},\"isPartOf\":{\"@type\":\"WebSite\",\"name\":\"FurniSwap\",\"url\":\"$SITE/\"}}"
  elif [[ "$KIND" == "hub" ]]; then
    main_ld="{\"@type\":\"CollectionPage\",\"name\":\"$H1\",\"description\":\"$DESC\",\"url\":\"$url\"}"
  elif [[ "$KIND" == "guide" ]]; then
    main_ld="{\"@type\":\"Article\",\"headline\":\"$H1\",\"description\":\"$DESC\",\"image\":\"$first_img\",\"datePublished\":\"$PUBLISHED\",\"dateModified\":\"$PUBLISHED\",\"inLanguage\":\"en-PK\",\"mainEntityOfPage\":\"$url\",\"author\":{\"@type\":\"Organization\",\"name\":\"FurniSwap\",\"url\":\"$SITE/\"},\"publisher\":{\"@type\":\"Organization\",\"name\":\"FurniSwap\",\"logo\":{\"@type\":\"ImageObject\",\"url\":\"$SITE/resources/brand-logo-primary.png\"}}}"
  else
    main_ld="{\"@type\":\"Service\",\"name\":\"$H1\",\"serviceType\":\"Furniture exchange\",\"description\":\"$DESC\",\"url\":\"$url\",\"image\":\"$first_img\",\"provider\":{\"@id\":\"$SITE/#business\",\"@type\":\"FurnitureStore\",\"name\":\"FurniSwap\",\"url\":\"$SITE/\",\"telephone\":\"+92-318-1955181\"},\"areaServed\":[{\"@type\":\"City\",\"name\":\"Islamabad\"},{\"@type\":\"City\",\"name\":\"Rawalpindi\"}]}"
  fi
  local ld="{\"@context\":\"https://schema.org\",\"@graph\":[$main_ld,{\"@type\":\"BreadcrumbList\",\"itemListElement\":[$crumbs_ld]}"
  [[ -n "$faq_ld" ]] && ld+=",{\"@type\":\"FAQPage\",\"mainEntity\":[$faq_ld]}"
  ld+="]}"

  local meta_line=""
  [[ "$KIND" == "guide" ]] && meta_line="<p class=\"meta\">FurniSwap guide &middot; $(date -d "$PUBLISHED" '+%-d %B %Y')</p>"

  cat > "$out" <<EOF
<!DOCTYPE html>
<!-- Generated by tools/build-pages.sh from tools/pages/. Edit the source file, then rebuild. -->
<html lang="$LANG_ATTR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>$(esc "$TITLE")</title>
  <meta name="description" content="$(esc "$DESC")">
  <link rel="canonical" href="$url">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <meta name="theme-color" content="#C45C2A">
  <link rel="icon" type="image/png" href="/resources/brand-logo-mark.png">
  <link rel="apple-touch-icon" href="/resources/brand-logo-mark.png">
  <meta property="og:site_name" content="FurniSwap">
  <meta property="og:type" content="$([[ $KIND == guide ]] && echo article || echo website)">
  <meta property="og:locale" content="en_PK">
  <meta property="og:url" content="$url">
  <meta property="og:title" content="$(esc "$TITLE")">
  <meta property="og:description" content="$(esc "$DESC")">
  <meta property="og:image" content="$og_img">
  <meta property="og:image:width" content="$og_w">
  <meta property="og:image:height" content="$og_h">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="$(esc "$TITLE")">
  <meta name="twitter:description" content="$(esc "$DESC")">
  <meta name="twitter:image" content="$og_img">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@600;700&family=DM+Sans:wght@400;500;600;700&family=Noto+Nastaliq+Urdu:wght@400;600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/resources/landing.css?v=$IMG_V">
  <script type="application/ld+json">$ld</script>
  $(clarity_snippet)
</head>
<body>
  <header class="top">
    <div class="inner">
      <a href="/" aria-label="FurniSwap home"><img src="/resources/logo-horizontal-sm.png?v=2" alt="FurniSwap" width="442" height="100"></a>
      <nav><a href="/furniswap-catalogue">Designs</a><a href="/guides/">Guides</a><a class="wa" href="$wa" target="_blank" rel="noopener">WhatsApp</a></nav>
    </div>
  </header>
  <main>
    <p class="crumbs">$crumbs_html</p>
    <h1>$H1</h1>
    $meta_line
    ${HERO:-}
    <p class="lead">$LEAD</p>
    <div class="cta-row">
      <a class="btn primary" href="$wa" target="_blank" rel="noopener">$cta_label</a>
      <a class="btn" href="/#valuation">Get a free valuation online</a>
    </div>
    <article class="body">
$BODY
    </article>
    $imgs
    $faq_html
    <section class="closing">
      <h2>Ready to swap?</h2>
      <p>Send 3 to 4 clear photos of your old furniture on WhatsApp at <strong>0318 1955181</strong>. We usually reply with your swap credit within 30 minutes. The valuation is free, with no obligation.</p>
      <a class="btn primary" href="$wa" target="_blank" rel="noopener">Start on WhatsApp</a>
    </section>
  </main>
  <footer class="site">
    <nav>$FOOTER_LINKS
    </nav>
    <p>&copy; 2026 FurniSwap Pakistan &middot; Islamabad &amp; Rawalpindi &middot; 0318 1955181</p>
  </footer>
  <a class="wa-sticky" href="$wa" target="_blank" rel="noopener" aria-label="Chat with FurniSwap on WhatsApp">WhatsApp us</a>
</body>
</html>
EOF
  echo "built $out"
}

bash tools/gen-designs.sh
for f in tools/pages/*.sh tools/pages/designs/*.sh; do build "$f"; done

# llms.txt: a plain-text map of the site for AI assistants (https://llmstxt.org)
{
  cat tools/llms-header.md
  printf '
## Service pages

%s' "${LLMS[service]}"
  printf '
## Guides

%s%s' "${LLMS[hub]}" "${LLMS[guide]}"
  printf '
## Designs (made to order, prices on the design pages)

%s' "${LLMS[design]}"
  printf '
## Other pages

- [Catalogue of all designs](%s/furniswap-catalogue)
- [Swap credit calculator](%s/furniswap-calculator)
- [Privacy policy](%s/privacy)
' "$SITE" "$SITE" "$SITE"
} > llms.txt
echo "built llms.txt"
