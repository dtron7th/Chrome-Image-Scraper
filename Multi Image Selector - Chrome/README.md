# Sozin Multi Image Selector

A Chrome extension that collects every picture on a page (Google Images, Pinterest, Flickr, or any site with pictures) and lets you pick and download them.

## Install

1. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right). Leave it on.
2. Press **Load unpacked** and choose this folder.
3. Press the puzzle icon in the toolbar and pin **Sozin Multi Image Selector**.

## Use

1. Open a page with pictures, such as a Google Images search, and press the toolbar button.
2. The page scrolls by itself while a card counts the pictures. Keep that page in front. **Open now** stops early and keeps what it has.
3. The collector opens in its own window and fills the screen. Minimize, switch to a normal window and Close are at the top of the side bar (F11 also switches).

**Select:** click pictures, Shift+click for a range, or drag a box around them. Ctrl+A selects everything shown and Esc clears. Double-click opens a preview.

**Filters:** All, Large (1200 px or more on the long side), Medium (500 to 1199), Small (under 500), and file type.

**Download:**
- **Complete set** saves every collected picture, including any the filters are hiding.
- **Selected** saves the ones you ticked.
- **Single image** saves the last picture you clicked. If you haven't clicked one, it asks you to.

Files go to `Downloads\Multi Image Selector\<name>`, or into one ZIP. If Chrome is set to ask where to save each file, ZIP asks only once.

The extension looks for the full-size version of each picture. If a site refuses to send it, you get the largest copy that does load.

## Crop

**Crop** in the top bar opens a window for a width and height in pixels. Every picture is scaled to fill that size and the overhang is cut evenly from the edges, so all of them come out at exactly that size. Pictures smaller than the size are enlarged.

Downloads and Claude Export both use the crop. The originals stay as they were: open the window again and press **Remove crop** to go back. Cropped GIFs become still PNG pictures, and AVIF becomes WebP.

## Claude Export

This group in the side bar on the right picks up to 20 of your selected pictures, the most Claude takes in one chat. The chosen ones are numbered in the picture area.

- **Search term** is filled in from the page's search bar. You can change it.
- **Turn on picture matching** downloads a small AI model once (154 MB, OpenAI's CLIP from Hugging Face). After that the extension looks at each picture and ranks it by how well it shows the search term, updating as it goes. It all runs on your computer. Until it's turned on, only titles, file names and the site's own order are used. Search terms work best in English.
- **Closest to the search** narrows your selected pictures to the best matches. Pictures it filters out go dark but stay selected. The closest ones come first.
- **Get random pictures** takes a random 20 from whatever the slider leaves. Press it again for a different mix. Moving the slider or changing the term goes back to the closest ones.
- **Copy images** puts them on the clipboard as one numbered sheet, because Chrome can only copy one picture at a time.
- **Download** saves them as separate files in their own folder, ready to drag into Claude. File types Claude doesn't accept (AVIF, SVG, BMP) are converted to PNG.

## Updates

Each time the collector window opens, it checks [github.com/dtron7th/Chrome-Image-Scraper](https://github.com/dtron7th/Chrome-Image-Scraper) for a newer version and asks before updating. The first time, it also asks for this folder, because Chrome only lets an extension write to a folder you choose. If the new files are already in this folder (copied in, or pulled with git), it only offers a restart.

**Publishing an update:**
1. Raise `version` in `manifest.json`.
2. Put the same number on the first line of `version.txt`, with what's new on the lines below.
3. Put the changed files in the `Multi Image Selector - Chrome` folder of the local clone (`Documents\GitHub\Chrome-Image-Scraper`), then commit and push in GitHub Desktop. `Upload to GitHub.bat` does this step too.

The repo has to stay public. If it is renamed, or the folder inside it moves, change `REPO` or `FOLDER` in `config.js`.

## Files

| File | What it does |
| --- | --- |
| `background.js` | Toolbar button, starts scans, opens the window |
| `scan.js`, `hook.js` | Run on the page: scroll, collect, find full-size links |
| `collector.html`, `.css`, `.js` | The collector window |
| `fonts.css` | The Geist typefaces (SIL Open Font License) |
| `pictures.js` | Reads picture size and type, downloads, makes ZIPs |
| `claude-export.js` | Ranks pictures against the search, makes the copy sheet, converts files for Claude |
| `ai.js`, `ai/` | Picture matching: the model runner, its worker and word list |
| `updater.js`, `config.js` | Update check and install |
