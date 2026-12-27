const fs = require("node:fs"),
  path = require("node:path");
const read = (file, encoding = "utf8") =>
  fs.readFileSync(path.join(__dirname, file), encoding);
const style = read("style.css")
  .replace("food.png", "data:image/png;base64," + read("food.png", "base64"))
  .replace(
    "hills.svg",
    "data:image/svg+xml;base64," + read("hills.svg", "base64"),
  );
const html = read("index.html")
  .replace(/<link[^>]+style.css[^>]*>/, () => "<style>" + style + "</style>")
  .replace(
    /<script src="([^"]+)"><\/script>/g,
    (_, file) => "<script>" + read(file) + "</script>",
  );
fs.writeFileSync(path.join(__dirname, "DineHalo.html"), html);
