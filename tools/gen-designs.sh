#!/usr/bin/env bash
# Generates one page source per catalogue design (tools/pages/designs/*.sh) from tools/designs.tsv.
# Run automatically by tools/build-pages.sh. Edit designs.tsv, not the generated files.
set -euo pipefail
IMG_V="${IMG_V:-20261208}"
cd "$(dirname "$0")/.."
OUT="tools/pages/designs"
rm -rf "$OUT"; mkdir -p "$OUT"

slugify() { printf '%s' "$1" | sed 's/é/e/g' | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g'; }

declare -A LABEL=( [sofa]="Modern Sofa" [lshape]="L-Shape Sofa" [dining]="Dining Set" [bed]="Bed" [furniture]="Furniture" )
declare -A PREFIX=( [sofa]="S" [lshape]="FS-L" [dining]="D" [bed]="B" [furniture]="F" )
declare -A TITLEWORD=( [sofa]="Custom Sofa" [lshape]="L-Shape Sofa" [dining]="Dining Set" [bed]="Custom Bed" [furniture]="Custom Furniture" )
declare -A NOUN=( [sofa]="sofa" [lshape]="sofa" [dining]="dining set" [bed]="bed" [furniture]="furniture" )
declare -A XPAGE=( [sofa]="/sofa-exchange" [lshape]="/sofa-exchange" [dining]="/dining-table-exchange" [bed]="/bed-exchange" [furniture]="/furniture-exchange-islamabad" )
declare -A MADE=(
  [sofa]="Made to order in our workshop on a solid Acacia or Sheesham wood frame with high-resilience foam. Choose the fabric and colour, and we can adjust the length and depth to fit your wall."
  [lshape]="Made to order in our workshop on a solid Acacia or Sheesham wood frame with high-resilience foam. Choose the fabric and colour, which side the chaise sits on, and the length of each side to fit your corner."
  [dining]="Made to order in solid Acacia or Sheesham wood. Choose the table size, the number of chairs, the wood finish and the chair fabric to suit your dining room."
  [bed]="Made to order on a solid Acacia or Sheesham wood frame. Choose the bed size, the headboard fabric and colour, and the wood finish to match your room."
  [furniture]="Made to order in our workshop in solid Acacia or Sheesham wood. Choose the size, the wood finish, the stone or fabric, and the handles to suit your room."
)

# Designs that have fabric-colour photos (see tools/colours.tsv and catalogue/img/colours/)
declare -A COLNAME=( [cream]="cream / ivory" [taupe]="taupe" [mustard]="mustard" [charcoal]="charcoal grey" [sage]="sage green" [rust]="terracotta" )
declare -A COLLABEL=( [cream]="Cream / Ivory" [taupe]="Taupe" [mustard]="Mustard" [charcoal]="Charcoal Grey" [sage]="Sage Green" [rust]="Terracotta" )
declare -A COLHEX=( [cream]="#EDE3D1" [taupe]="#9A8878" [mustard]="#C58B3A" [charcoal]="#4A4A4D" [sage]="#9FB19B" [rust]="#B4562E" )
declare -A NATIVECOL=()
declare -A COLSET=()
if [[ -f tools/colours.tsv ]]; then
  while IFS=$'\t' read -r ckey cnative cset; do
    [[ "$ckey" == "key" || -z "$ckey" ]] && continue
    NATIVECOL["$ckey"]="${cnative%$'\r'}"
    COLSET["$ckey"]="${cset%$'\r'}"
  done < tools/colours.tsv
fi

# Selling prices (tools/prices.tsv). Designs not listed stay "price on request".
declare -A PRICE PERSEAT
if [[ -f tools/prices.tsv ]]; then
  while IFS=$'\t' read -r pcode pprice pseat; do
    [[ "$pcode" == "code" || -z "$pcode" ]] && continue
    PRICE["$pcode"]="${pprice%$'\r'}"; PERSEAT["$pcode"]="${pseat%$'\r'}"
  done < tools/prices.tsv
fi
fmt() { printf '%s' "$1" | sed -E ':a;s/([0-9])([0-9]{3})($|,)/\1,\2\3/;ta'; }

# Read all rows first so each page can link to others in its collection
mapfile -t ROWS < <(tail -n +2 tools/designs.tsv | tr -d '\r' | grep -v '^$')
declare -A SLUGOF NAMEOF
for r in "${ROWS[@]}"; do
  IFS=$'\t' read -r k n w h name desc bestfor <<< "$r"
  code="${PREFIX[$k]}$n"
  SLUGOF["$k-$n"]="designs/$(slugify "$code")-$(slugify "$name")"
  NAMEOF["$k-$n"]="$name"
done

for r in "${ROWS[@]}"; do
  IFS=$'\t' read -r k n w h name desc bestfor <<< "$r"
  code="${PREFIX[$k]}$n"
  slug="${SLUGOF[$k-$n]}"
  # three related designs from the same collection (the next ones, wrapping round)
  related=""; mapfile -t same < <(printf '%s\n' "${ROWS[@]}" | awk -F'\t' -v k="$k" '$1==k{print $2}')
  idx=0; for i in "${!same[@]}"; do [[ "${same[$i]}" == "$n" ]] && idx=$i; done
  for off in 1 2 3; do
    m="${same[$(( (idx+off) % ${#same[@]} ))]}"
    related+="  <li><a href=\"/${SLUGOF[$k-$m]}\">${NAMEOF[$k-$m]}</a> (${PREFIX[$k]}$m)</li>"$'\n'
  done
  # Interwood-style colour swatches under the hero photo (only for designs in tools/colours.tsv)
  IMGDECL="IMAGES=()"; COLBODY=""; SWATCHES=""; HEROID=""
  if [[ -n "${NATIVECOL[$k-$n]:-}" ]]; then
    nat="${NATIVECOL[$k-$n]}"; HEROID=' id="heroPhoto"'
    btns=""
    for c in ${COLSET[$k-$n]//,/ }; do
      if [[ "$c" == "$nat" ]]; then src="/catalogue/img/$k-$n.jpg?v=$IMG_V"
      elif [[ -f "catalogue/img/colours/$k-$n-$c.jpg" ]]; then src="/catalogue/img/colours/$k-$n-$c.jpg?v=$IMG_V"
      else continue; fi
      on="false"; cls="swatch"; [[ "$c" == "$nat" ]] && { on="true"; cls="swatch active"; }
      btns+="<button type=\"button\" class=\"$cls\" style=\"background:${COLHEX[$c]}\" data-src=\"$src\" data-name=\"${COLLABEL[$c]}\" title=\"${COLLABEL[$c]}\" aria-label=\"${COLLABEL[$c]}\" aria-pressed=\"$on\"></button>"
    done
    SWATCHES="<div class=\"colour-pick\"><p class=\"colour-label\">Colour: <b class=\"colour-name\">${COLLABEL[$nat]}</b></p><div class=\"swatches\" role=\"group\" aria-label=\"Fabric colour\">$btns</div><p class=\"colour-note\">Tap a colour to see the $name in it. We confirm the exact shade with a fabric swatch before we start.</p></div><script src=\"/resources/colour-pick.js?v=$IMG_V\" defer></script>"
  fi
  DESCPRICE="Price on request, with credit for your old furniture."
  PRICELI="on request, depending on size, wood and fabric"
  FAQANS="Every FurniSwap piece is made to order, so the price depends on the size, wood and fabric you choose. Send the design code $code on WhatsApp to 0318 1955181 for a quote, and the value of your old furniture is deducted from it."
  if [[ -n "${PRICE[$code]:-}" ]]; then
    pf="$(fmt "${PRICE[$code]}")"
    DESCPRICE="From Rs. $pf, with credit for your old furniture."
    PRICELI="from Rs. $pf"
    FAQANS="The $name ($code) starts from Rs. $pf."
    if [[ -n "${PERSEAT[$code]:-}" ]]; then
      ps="$(fmt "${PERSEAT[$code]}")"
      PRICELI="$PRICELI, about Rs. $ps per seat"
      FAQANS="$FAQANS That works out at about Rs. $ps per seat."
    fi
    PRICELI="$PRICELI. The final price depends on size, wood and fabric"
    FAQANS="$FAQANS Because every piece is made to order, the final price depends on the size, wood and fabric you choose. Send the design code $code on WhatsApp to 0318 1955181 for an exact quote, and the value of your old furniture is deducted from it."
  fi
  cat > "$OUT/$(basename "$slug").sh" <<EOF
# Generated by tools/gen-designs.sh from tools/designs.tsv — do not edit by hand.
SLUG="$slug"
KIND="design"
TITLE="$name ($code) | ${TITLEWORD[$k]} in Islamabad | FurniSwap"
DESC="$name by FurniSwap: $desc Made to order in solid wood for Islamabad and Rawalpindi homes. $DESCPRICE"
H1="$name"
CRUMB="$name"
PARENT_NAME="Designs"
PARENT_URL="furniswap-catalogue"
MAIN_IMG="catalogue/img/$k-$n.jpg"
MAIN_W="$w"
MAIN_H="$h"
CTA_LABEL="Ask for a quote on WhatsApp"
WA_TEXT="Hi FurniSwap! I'm interested in design $code – $name from your catalogue. Please send me a quote."
LEAD="$desc ${LABEL[$k]} design <strong>$code</strong>, made to order by FurniSwap."
HERO='<figure class="hero-img"><img$HEROID src="/catalogue/img/$k-$n.jpg?v=$IMG_V" width="$w" height="$h" alt="$name, FurniSwap ${LABEL[$k],,} design $code" fetchpriority="high"></figure>$SWATCHES'
$IMGDECL
BODY=\$(cat <<'BODYEOF'
<h2>Who it suits</h2>
<p>$bestfor</p>

<h2>Made to your order</h2>
<p>${MADE[$k]}</p>
<ul>
  <li><strong>Design code:</strong> $code</li>
  <li><strong>Collection:</strong> ${LABEL[$k]}</li>
  <li><strong>Price:</strong> $PRICELI</li>
  <li><strong>Warranty:</strong> 1 year</li>
  <li><strong>Delivery and assembly:</strong> Rs. 0 in Islamabad and Rawalpindi</li>
</ul>

<h2>Swap your old ${NOUN[$k]} for the $name</h2>
<p>Send photos of your old ${NOUN[$k]} on WhatsApp and we'll value it, usually within 30 minutes. That credit comes off the price of the $name, and on delivery day our team assembles your new furniture and takes the old pieces away in the same visit. <a href="${XPAGE[$k]}">How the ${NOUN[$k]} exchange works</a>.</p>

<h2>More ${LABEL[$k]} designs</h2>
<ul>
$related</ul>
<p><a href="/furniswap-catalogue">See all 46 designs</a> or send us your own Pinterest reference.</p>$COLBODY
BODYEOF
)
FAQ=(
  "How much does the $name ($code) cost?|$FAQANS"
  "Can I trade in my old ${NOUN[$k]} for the $name?|Yes. Send photos of your old ${NOUN[$k]} and we will give you a swap credit. You pay only the difference, and we take the old piece away when we deliver the new one."
)
EOF
done
echo "generated ${#ROWS[@]} design sources"
