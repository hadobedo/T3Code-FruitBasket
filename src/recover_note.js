// What broke, for the line on this screen and the app's log (t3RecoverNote,
// recover_diag.h, which checks the same lists again). Only fixed names: the
// error's type, the innermost of the app's own components in React's
// component stack, and the screen the app last drew (reader.jsx's
// t3Screen). Never the message, which can carry thread content, paths or
// server replies, and never the stack itself.
export const kinds=['TypeError','RangeError','ReferenceError','SyntaxError','Error'];
export const places=['App','Chats','Chat','Menu','Hints','Glyph','Review','Pad','PairScreen','Section','Detail',
  'AttachmentPreview','Markdown','Home','HomeScreen','Feed','FeedFixture','ThreadFeed','Composer','ThreadComposer',
  'AppTextInput','MenuPopupItems','PhoneNavigation','AndroidWorkspaceNavigation','PullRequestListRow','IssueListRow',
  'SymbolView','Dot'];
export const screens=['pair','connect','chats','section','loading','chat','older','error','menu','pad','editing',
  'compose','preview','detail','review','bar','filters'];
export function describe(error,stack,screen){
  let name;
  try{name=error?.name;}catch{}
  const kind=error instanceof Error&&kinds.includes(name)?name:'other';
  let place='unknown';
  for(const line of String(stack||'').split('\n')){
    // The bundler numbers names it has seen before (App3, Menu7).
    const frame=/^\s*(?:at|in)\s+([A-Za-z_$][\w$]*?)\d*(?:\s|$)/.exec(line)?.[1];
    if(frame&&places.includes(frame)){place=frame;break;}
  }
  return {kind,place,screen:screens.includes(screen)?screen:'unknown'};
}
