# Model card: Plot Auto NAIP, 70 epochs

**Purpose.** Estimate visible lawn area inside a caller-selected area of interest. This is an aid to human review, not a survey, a parcel map, or a way to see through a tree. The shipped ONNX is the same 70-epoch NAIP export used by the author, not the earlier Esri-imagery experiment.

| | |
| --- | --- |
| Model | FPN with MobileNetV2 encoder; 512 × 512 input |
| Input | Five aligned channels: red, green, blue, near infrared and a rasterized building-footprint layer. Input bytes are normalized by 255. |
| Output | Per-pixel land-cover classes: lawn, tree, house, pool/water, paved, car, bed/dirt and tree over hard surface |
| Export | `models/plotauto-naip-70.onnx`, 11,261,811 bytes |
| SHA-256 | `dfbcfbc21649711affc7f6656bb6c305c17813621b9c70c585b12050bc799dd7` |

## Training and data

- Source images: [USDA NAIP RGB and near-infrared aerial imagery](https://www.fsa.usda.gov/sites/default/files/documents/fourband_info_sheet_2015.pdf). No Esri basemap imagery was used for this export.
- Geography: Florida residential parcel samples. Parcel polygons came from the [Florida statewide cadastral data](https://www.floridarevenue.com/property/Pages/Cofficial_GIS.aspx); building polygons came from [FEMA/ORNL USA Structures](https://catalog.data.gov/dataset/usa-structures). The application does not redistribute the private sample records, parcel extracts, imagery cache or teacher weights.
- Labels: [SAM 3](https://ai.meta.com/research/publications/sam-3-segment-anything-with-concepts/) concept masks, generated on the NAIP RGB views and combined by fixed rules. These are automatic labels, not hand surveys. SAM 3 is not required to run the standalone tool.
- Split: 4,505 training, 154 validation, 442 held-out parcels, separated by locality. The 404-parcel comparison uses those eligible under the evaluation filters. See [the paper](PAPER.md) for details and limits.

## What the numbers mean

On the 404-parcel comparison, median absolute area difference against the teacher labels was about **58 sq ft**, down from **223 sq ft** for the prior published baseline evaluated in the same harness. On the 224 wooded parcels in that evaluation, the corresponding values were about **64** and **265 sq ft**. Those are medians against a proxy, not an error bound for individual lawns. They do not validate use beyond the Florida test localities. They also do not validate results when the building layer is missing.

## When to distrust an estimate

Review the mask when there is canopy, heavy shadow, brown or dormant turf, a recently changed yard, stale or missing imagery, narrow strips, incomplete building footprints, or a target area extending beyond the property. The estimate is limited to what the aerial image and input boundary support. Independently traced or surveyed validation, especially outside Florida, is the main next step.

The first release publishes the runnable inference code, the ONNX weights, and aggregate study results, not a bit-for-bit retraining bundle. The MIT terms cover this repository's original app code, documentation and bundled ONNX; dependencies and external datasets keep their own terms.
