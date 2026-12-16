// The phone already supplies the outer gutter. Android's swipe margins and
// touch padding would indent every row a second time.
import {getThreadListV2RowAppearance as appearance} from 'fruitbasket/android-row';
export * from 'fruitbasket/android-row';
export const THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME='px-2 py-[1px]';
export function getThreadListV2RowAppearance(...args){
  const row=appearance(...args);
  const style={...row.style,borderRadius:8};
  return {...row,style,cardStyle:style,swipeContainerStyle:{overflow:'hidden',borderRadius:8,marginVertical:1}};
}
