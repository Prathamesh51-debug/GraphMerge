(() => {
  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  const tokens = ["paper", "sheet", "wash", "ink", "muted", "edge", "accent", "header", "header-ink", "header-accent"];
  const palettes = {
    oxblood: ["#f9f0de", "#fffaf0", "#efdfca", "#382725", "#684d47", "#b19782", "#752f41", "#4e1b29", "#fff2dd", "#e9bc85"],
    forest: ["#f6eed9", "#fffbf0", "#e8dfc7", "#282b20", "#535846", "#ab9a75", "#355a44", "#173a2e", "#f9f0d7", "#d8bc79"],
    brass: ["#efe7d7", "#fbf6eb", "#e3d5bc", "#282520", "#605143", "#ac9774", "#76501f", "#292521", "#f6ead2", "#dcb176"],
    bottle: ["#e7eee4", "#f6f8ef", "#d3e0d1", "#1e3228", "#465c50", "#82978a", "#26664e", "#10392e", "#e6eee4", "#abdbbd"],
    plum: ["#f0e5e8", "#fff7f4", "#e6d6df", "#352331", "#654b5c", "#ae8d9d", "#713b60", "#391e36", "#fbece0", "#e6aa88"],
  };
  const requested = params.get("palette");
  const palette = Object.hasOwn(palettes, requested) ? requested : "oxblood";
  root.dataset.palette = palette;
  root.style.colorScheme = "light";
  tokens.forEach((token, index) => root.style.setProperty("--gm-" + token, palettes[palette][index]));

  if (params.get("embed") === "1") {
    root.dataset.embedded = "true";
    const base = document.createElement("base");
    base.target = "_top";
    document.head.append(base);
  }
})();
