// Reduced-motion implementation. Layout changes apply at their target value.
import {useRef} from 'react';
import {View} from 'react-native';
export default {View,createAnimatedComponent:component=>component};
export const ReduceMotion={System:'system'};
const transition=()=>FadeIn;
export const FadeIn={delay:transition,duration:transition,reduceMotion:transition};
export const FadeOut=FadeIn;
const shared=value=>({value,get(){return this.value;},set(next){this.value=typeof next==='function'?next(this.value):next;}});
export function useSharedValue(initial){
  return useRef(shared(initial)).current;
}
export const withTiming=value=>value;
export const useAnimatedStyle=compute=>compute();
export const useDerivedValue=compute=>shared(compute());
// Runs while rendering, not after: styles are computed then too, and need the value it sets.
export function useAnimatedReaction(prepare,react){
  const last=useRef(null),before=last.current,next=prepare();
  if(before&&Object.is(before.value,next)) return;
  last.current={value:next};
  react(next,before?before.value:null);
}
export const useReducedMotion=()=>true;
