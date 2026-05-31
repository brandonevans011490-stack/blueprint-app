# Concrete Blueprint AI

Working browser-based PWA prototype for turning a concrete work-area photo into a simple blueprint estimate drawing.

## Run Locally

```powershell
node server.js
```

Then open:

```text
http://localhost:4173
```

## Workflow

1. Upload or take a photo.
2. Enter one known length in feet.
3. Tap the two endpoints for that known length.
4. Run auto detect.
5. Review or drag outline points if needed.
6. Export PDF or PNG.

## Included

- React app delivered as a static PWA
- Local OpenCV.js contour detection with canvas fallback
- Scale tool from one known dimension
- Automatic polygon outline
- Editable cleanup mode
- Square footage, perimeter, concrete yards, mesh, and rebar estimates
- Customer, address, date, company, logo, and note fields
- IndexedDB project history
- Blueprint-style SVG output
- PDF and PNG export
- Vercel-ready static config

Measurements are approximate and must be field verified.
