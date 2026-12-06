const R=6378137;
export function inverse([x,y]) {return [Math.atan(Math.sinh(y/R))*180/Math.PI,x/R*180/Math.PI];}
