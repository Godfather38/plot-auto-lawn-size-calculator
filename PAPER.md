# Plot Auto Lawn Size Calculator

## Can a small model measure visible lawn from public aerial imagery?

**Marshall Perry · Independent research note · December 2026**

### Abstract

A lawn, a driveway, and a tree crown can all sit inside the same property line. The job is to tell them apart, not to measure the property. I trained a small image segmentation model using public USDA aerial imagery and labels generated with Segment Anything Model 3 (SAM 3). On 404 held-out Florida lots with sufficient label coverage, the 70-epoch model differed from the teacher by a median of **58 square feet**, down from **223** for an earlier NAIP model. A separate pixel-level check showed **0.582 lawn intersection-over-union**. The model can get the total close while still drawing the wrong outline. Neither result measures agreement with a survey.

### What I built

Plot Auto takes a defined area, an aerial image, and a building-footprint mask. It predicts which pixels are lawn and uses the image's geographic scale to estimate their area. The useful output is a lawn outline you can inspect along with the square footage, not a number presented as certain. It estimates **visible lawn**; it does not claim to see through a tree canopy.

### Data and training

The dataset used **5,101 Florida lots**: 4,505 for training, 154 for validation, and 442 held out for testing. The split was by geographic collection area, not a random shuffle of nearby lots. The imagery was from USDA's National Agriculture Imagery Program (NAIP); parcel outlines defined the sites, and mapped structures supplied building footprints. The input to each prediction was a 512 × 512 crop with five channels: red, green, blue, near-infrared, and a rasterized building-footprint mask. Those 512 pixels describe the model input, not the native resolution of every aerial flight.

SAM 3 produced masks from text prompts such as “lawn,” “tree,” and “driveway.” I combined these masks with vegetation and geometry rules to make the training labels, leaving ambiguous pixels out of the training loss. The student was a Feature Pyramid Network with a MobileNetV2 backbone, trained for 70 epochs with class-weighted cross-entropy. It predicts eight classes, including lawn, tree, paved surface, and tree over hard surface. The exported ONNX model has about **2.8 million parameters** and is **11.3 MB** (decimal); inference does not run SAM 3.

### Results

All three ONNX exports below were evaluated on the same NAIP crops, using the same geographic scale and scoring mask. The evaluation counted only labeled area inside each lot. Of 442 test lots, 404 met the minimum 60% label-coverage rule; 224 of those had at least 20% reference canopy. Area error is the absolute difference from the teacher-based reference, not from a field measurement.

| Model | Median area difference, all 404 | Mean area difference, all 404 | Same size band as reference | Median difference, 224 wooded lots |
| --- | ---: | ---: | ---: | ---: |
| Earlier NAIP export | 223 sq ft | 472 sq ft | 364 / 404 | 265 sq ft |
| 30-minute NAIP export | 59 sq ft | 177 sq ft | 391 / 404 | 60 sq ft |
| 70-epoch NAIP export | **58 sq ft** | **176 sq ft** | **398 / 404** | 64 sq ft |

The 70-epoch model matched more size bands, but it did not beat the 30-minute model on wooded lots. In a separate training-script check over the 442 holdouts, lawn intersection-over-union was **0.582**: about 58% of the area marked as lawn by either the prediction or the reference was marked as lawn by both, over the scored pixels. That is why the outline matters even when the total looks good. I do not report an end-to-end speedup here; exporting a small model does not make aerial imagery arrive faster.

### What this doesn't prove

The model was trained to imitate rules built around SAM 3, then checked against the same kind of reference on new lots. It could repeat the teacher's mistakes. Excluding uncertain pixels and low-coverage lots also means the area scores don't say how it performs across entire properties. The study did not establish accuracy under canopy, outside Florida, or against field measurements.

The next useful test is to freeze this model and ask independent reviewers to trace whole lots in new regions, without seeing its predictions. Include open lawns, deep shade, dormant turf, and lots with little or no grass. Report outline overlap, area error, directional bias, and cases where no estimate can be made. For a smaller subset, compare with measurements taken on the ground.

### Sources

- USDA, [National Agriculture Imagery Program service](https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer).
- Carion et al., [SAM 3: Segment Anything with Concepts](https://arxiv.org/abs/2511.16719), 2025.
- Lin et al., [Feature Pyramid Networks for Object Detection](https://openaccess.thecvf.com/content_cvpr_2017/html/Lin_Feature_Pyramid_Networks_CVPR_2017_paper.html), CVPR 2017.
- Sandler et al., [MobileNetV2: Inverted Residuals and Linear Bottlenecks](https://openaccess.thecvf.com/content_cvpr_2018/html/Sandler_MobileNetV2_Inverted_Residuals_CVPR_2018_paper.html), CVPR 2018.
