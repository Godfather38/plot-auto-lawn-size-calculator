# Plot Auto Lawn Size Calculator

Measure **visible lawn** from USDA aerial imagery. Choose an area on the ground, run the bundled 70-epoch model, then review the predicted grass on the image and correct it before using the square footage. The runtime and your corrections stay on the machine serving the app; it sends the crop bounds to USDA to retrieve imagery. No account, API key, GPU, or SAM installation is needed. Internet access to USDA NAIP is required, even when the app runs locally.

## Run it locally

Install Node.js 22 or newer, then:

```sh
git clone https://github.com/Godfather38/plot-auto-lawn-size-calculator.git
cd plot-auto-lawn-size-calculator
npm ci
npm start
```

Open **http://127.0.0.1:8787**. Click **Load a park example**, then **Measure lawn** to try it without entering an address. For your own lot, supply bounds as west, south, east, north in decimal degrees, or use a GeoJSON parcel in WGS84 (longitude first). Use **Paint lawn** and **Erase lawn** to correct the mask, then **Download result** to save it. The editable mask is not a surveyed outline. The outline you supply limits where the tool counts grass; a rectangle isn't a property boundary. If you know the building footprints, add them as GeoJSON for the fifth model input. Without them, the app sends a blank building layer. The paper's benchmark used building outlines, so don't assume the same error without them.

## Deploy it on a server

```sh
docker build -t plot-auto-lawn-size-calculator .
docker run --rm -p 127.0.0.1:8787:8787 plot-auto-lawn-size-calculator
```

The container runs without root. To share it, put it behind an HTTPS reverse proxy and set `PUBLIC_ORIGIN` to the exact public origin (e.g. `https://lawns.example.com`). Keep port 8787 private, and put authentication or rate limits at the proxy before allowing access from the internet. A health check is available at `GET /healthz`. For a plain Node deployment, `HOST` and `PORT` set the bind address and port; the default is loopback on 8787.

The workload is capped at 16 outstanding requests, three concurrent imagery jobs, and one inference job per process by default. Set `PLOT_MAX_REQUESTS`, `PLOT_IMAGERY_JOBS`, and `PLOT_REQUEST_MS` deliberately if you change those limits. Run a single process first; more replicas multiply the traffic to USDA. A 429 or 503 is a reason to wait, not to increase retry pressure.

## Read the research

- [Short paper](PAPER.md): how the model was trained, how we scored it, and what the results don't prove.
- [Model card](MODEL_CARD.md): inputs, dataset provenance, weights checksum, and known limitations.
- [Aggregate evaluation](evaluation.csv): all scored and wooded-only benchmark results. No training addresses or images are bundled.

Run `npm test` for local tests; `npm run test:live` additionally contacts USDA. The project estimates visible lawn, not legal lot size or what is under a tree. Check its work before relying on the number, especially outside Florida or on dark, dry, or newly changed lawns.

The original app and bundled ONNX are [MIT-licensed](LICENSE). Third-party dependencies and data retain their own terms.
