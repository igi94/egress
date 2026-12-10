import assert from "node:assert/strict";
import {normalizeLayout,fitWorkspace,DESKTOP_MIN,DUAL_MIN,CENTER_MIN} from "../web/desktop-workspace.js";
assert.deepEqual(normalizeLayout(null),{impact:true,assistant:true,left:360,right:400,last:"impact"});
assert.equal(normalizeLayout({left:-100,right:9999}).left,300);
assert.equal(normalizeLayout({left:-100,right:9999}).right,620);
for(const width of [DESKTOP_MIN,1024,1280,DUAL_MIN,1600,1920,3840]){
  for(const last of ["impact","assistant"]){
    const fitted=fitWorkspace({impact:true,assistant:true,left:620,right:620,last},width);
    assert.ok(width-fitted.left-fitted.right-(fitted.impact?6:0)-(fitted.assistant?6:0)>=CENTER_MIN);
    if(width<DUAL_MIN){assert.equal(fitted[last],true);assert.equal(Number(fitted.impact)+Number(fitted.assistant),1);}
    else assert.ok(fitted.impact&&fitted.assistant&&fitted.left>=300&&fitted.right>=300);
  }
}
assert.deepEqual(fitWorkspace({},1920),{impact:true,assistant:true,left:360,right:400});
assert.deepEqual(fitWorkspace({},1280),{impact:true,assistant:false,left:360,right:0});
assert.deepEqual(fitWorkspace({impact:false,assistant:false},1920),{impact:false,assistant:false,left:0,right:0});
console.log("Desktop workspace sizing: PASS");
