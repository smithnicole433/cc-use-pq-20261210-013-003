const names={ requests:'入队',claims:'领取',left:'离队',resolved:'办结' };
const colors={ requests:'#3c628e',claims:'#417c63',left:'#be7c38',resolved:'#675387' };

function frame(ctx,width,height,peak) {
  ctx.fillStyle='#f5f8fc';
  ctx.fillRect(0,0,width,height);
  ctx.font='13px sans-serif';
  ctx.strokeStyle='#b5c8dd';
  ctx.fillStyle='#37506d';
  for (let i=0;i<=4;i++) {
    const y=height-42-i*(height-68)/4;
    ctx.beginPath();
    ctx.moveTo(40,y);
    ctx.lineTo(width-12,y);
    ctx.stroke();
    ctx.fillText((peak*i/4).toFixed(1),4,y+3);
  }
}
function bars(ctx,rows,key,width,height,peak) {
  const step=(width-54)/Math.max(rows.length,1);
  for (let index=0;index<rows.length;index++) {
    const row=rows[index];
    const left=41+index*step;
    const size=row[key]*(height-68)/peak;
    ctx.fillStyle=colors[key];
    ctx.fillRect(left,height-42-size,Math.max(2,step-5),size);
    if (step>22 || index%4 === 0) {
      ctx.fillStyle='#334e6e';
      ctx.fillText(String(row.start),left,height-21);
    }
  }
}
export function paint(canvas,values,key) {
  const ctx=canvas.getContext('2d');
  const { width,height }=canvas;
  const peak=Math.max(1,...values.map(row => row[key]));
  frame(ctx,width,height,peak);
  bars(ctx,values,key,width,height,peak);
  canvas.setAttribute('aria-label',names[key]+'趋势，单位为每段服务笔数');
}
