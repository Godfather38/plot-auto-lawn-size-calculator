importScripts('../../vendor/turf/turf.min.js', './runtime/ort/ort.wasm.min.js', './lawn-model.js');
const geometryModule = import('../mask-geometry.mjs');

const pending = new Map();
const loading = globalThis.LawnModel.load({
  modelUrl: new URL('./runtime/model.onnx', self.location.href).href,
  ortPath: new URL('./runtime/ort/', self.location.href).href,
  route: 'browser', threads: 1,
  preferGpu: false,
});
loading.catch(() => {});

self.onmessage = async ({ data }) => {
  const { id, parcel, buildings } = data;
  if (data.cancel) {
    pending.get(id)?.abort();
    return;
  }
  const request = new AbortController();
  pending.set(id, request);
  try {
    const { lawnGeometry } = await geometryModule;
    const { labels, bounds, ranOn } = await globalThis.LawnModel.measure(parcel, {
      buildings,
      signal: request.signal,
    });
          const boundary=turf.feature(parcel);
          const features=[];
          for(const [geometry,crown] of [[lawnGeometry(labels,bounds,1),false],[lawnGeometry(labels,bounds,2),true]]){
            if(!geometry)continue;
            let clipped=turf.intersect(turf.feature(geometry),boundary);
            if(!clipped)continue;
            for(const building of buildings){
              clipped=turf.difference(clipped,building);
              if(!clipped)break;
            }
            if(!clipped)continue;
            clipped.properties={plotAuto:true,plotAutoCrown:crown};
            features.push(clipped);
          }
    if (!request.signal.aborted) self.postMessage({
      id,
      result: {
        parcel,
        features,
        providerLabel: 'USDA NAIP',
        route: ranOn,
      },
    });
  } catch (error) {
    if (!request.signal.aborted) self.postMessage({ id, error: error.message });
  } finally {
    pending.delete(id);
  }
};
