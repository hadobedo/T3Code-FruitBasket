// Render a bounded tail of the 32-column shell, including progress lines.
export function terminalText(history) {
  const lines=[''];
  let x=0,y=0;
  const input=history.slice(-8192).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'');
  for(const [ch,params,op] of input.matchAll(/\x1b\[([0-9;?]*)([a-zA-Z~])|[\s\S]/g)){
    if(op){
      const [a,b]=params.split(';').map(Number);
      if(op==='K')lines[y]=a===2?'':lines[y].slice(0,x);
      if(op==='J'&&a===2){lines.length=1;lines[0]='';x=y=0;}
      if(op==='A')y=Math.max(0,y-(a||1));
      if(op==='B')y=Math.min(lines.length-1,y+(a||1));
      if(op==='C')x=Math.min(31,x+(a||1));
      if(op==='D')x=Math.max(0,x-(a||1));
      if(op==='G')x=Math.min(31,(a||1)-1);
      if(op==='H'||op==='f'){
        y=Math.min(19,(a||1)-1);x=Math.min(31,(b||1)-1);
        while(lines.length<=y)lines.push('');
      }
    }else if(ch==='\r')x=0;
    else if(ch==='\b')x=Math.max(0,x-1);
    else if(ch==='\t')x=Math.min(32,x+8-x%8);
    else if(ch==='\n'){x=0;lines[++y]??='';}
    else if(ch>=' '){
      if(x>=32){x=0;lines[++y]??='';}
      lines[y]=lines[y].slice(0,x).padEnd(x)+ch+lines[y].slice(x+1);
      x++;
    }
  }
  return lines.join('\n').trimEnd().slice(-1600);
}
export const terminalKeys={'Interrupt (Ctrl+C)':'\x03',Enter:'\r',Tab:'\t',Escape:'\x1b',
  Up:'\x1b[A',Down:'\x1b[B',Left:'\x1b[D',Right:'\x1b[C',Backspace:'\x7f'};
