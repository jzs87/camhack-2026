// Inline model, fake data, land outline and Leaflet CSS into one self-contained HTML file.
const fs = require('fs'), path = require('path');
const here = f => path.join(__dirname, f);
const [, , landFile = here('vendor/land-110m.json'), leafletCss = here('vendor/leaflet-1.9.4.css'), outFile = here('lng-navigator.html')] = process.argv;
const r = f => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
let html = r('index.template.html');
html = html.replace('/*@LEAFLET_CSS@*/', () => fs.readFileSync(leafletCss, 'utf8'))
  .replace('/*@LAND@*/', () => '// Land polygons [lon, lat], Natural Earth 1:110m (public domain), rounded to 0.1°\nconst LAND = ' + fs.readFileSync(landFile, 'utf8') + ';')
  .replace('/*@MODEL@*/', () => r('model.js'))
  .replace('/*@DATA@*/', () => r('data-fake.js'));
fs.writeFileSync(outFile, html);
// Same page wrapped in a full document, for opening straight from disk.
const standalone = outFile.replace(/\.html$/, '.standalone.html');
fs.writeFileSync(standalone, '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<style>body{margin:0}[hidden]{display:none!important}</style>\n</head>\n<body>\n' + html + '\n</body>\n</html>\n');
console.log(outFile, (html.length / 1024).toFixed(0) + ' KB');
