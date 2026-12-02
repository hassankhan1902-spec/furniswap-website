// Colour swatches on design pages: swap the photo, show the colour name, add it to WhatsApp links.
(function () {
  var box = document.querySelector(".colour-pick");
  if (!box) return;
  var img = document.getElementById("heroPhoto");
  var nameEl = box.querySelector(".colour-name");
  var swatches = [].slice.call(box.querySelectorAll(".swatch"));
  var wa = [].slice.call(document.querySelectorAll('a[href^="https://wa.me/"]'));
  wa.forEach(function (a) { a.setAttribute("data-base", a.getAttribute("href")); });
  swatches.forEach(function (b) {
    var pre = new Image(); pre.src = b.getAttribute("data-src");
    b.addEventListener("click", function () {
      swatches.forEach(function (x) {
        var on = x === b;
        x.classList.toggle("active", on);
        x.setAttribute("aria-pressed", on ? "true" : "false");
      });
      var name = b.getAttribute("data-name");
      if (img) img.src = b.getAttribute("data-src");
      if (nameEl) nameEl.textContent = name;
      wa.forEach(function (a) {
        a.setAttribute("href", a.getAttribute("data-base") + encodeURIComponent(" Fabric colour: " + name + "."));
      });
    });
  });
})();
