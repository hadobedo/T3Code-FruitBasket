// The phone already supplies the outer gutter. Android's swipe margins and
// touch padding would indent every row a second time. Newer T3 drops "V2"
// from these names (thread-list-row-appearance): both names get the PS5 rows.
import * as upstream from 'fruitbasket/android-row';
export * from 'fruitbasket/android-row';
// (Looked up by name: the one this T3 lacks is no build warning.)
const appearance=['getThreadListV2RowAppearance','getThreadListRowAppearance'].map(n=>upstream[n]).find(Boolean);
export const THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME='px-2 py-[1px]';
export const THREAD_LIST_ROW_CONTENT_CLASS_NAME=THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME;
export function getThreadListV2RowAppearance(...args){
  const row=appearance(...args);
  const style={...row.style,borderRadius:8};
  return {...row,style,cardStyle:style,swipeContainerStyle:{overflow:'hidden',borderRadius:8,marginVertical:1}};
}
export const getThreadListRowAppearance=getThreadListV2RowAppearance;
