// Phone stand-in for upstream CollapsibleUserMessageBody. Upstream folds a
// user message 352 px or taller to 176 px and draws the fade with
// react-native-svg, which the phone has no renderer for: any long user
// message in the open chat threw "Unavailable: react-native-svg.default" and
// showed "This screen stopped working". The controller can't press its "Show
// full message" button either (only the selected row takes Right), so the
// phone keeps every user message whole, like long replies.
import {View} from 'react-native';

export function CollapsibleUserMessageBody({children}){
  return <View>{children}</View>;
}
