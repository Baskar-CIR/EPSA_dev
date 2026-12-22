declare module '@turf/jsts' {
  const jsts: {
    BufferOp: {
      bufferOp: (geom: unknown, distance: number, quadrantSegments?: number) => unknown;
    };
    GeoJSONReader: new () => { read: (geometry: unknown) => unknown };
    GeoJSONWriter: new () => { write: (geometry: unknown) => unknown };
  };
  export default jsts;
}
