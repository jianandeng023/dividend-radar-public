import type { Metadata } from 'next';
import { AssistantPrototype } from '../../../components/assistant-prototype/AssistantPrototype';

export const metadata: Metadata = {
  title: '三栏交互原型 · 股息雷达',
  robots: { index: false, follow: false },
};

export default function AssistantPrototypePage() {
  return <AssistantPrototype />;
}
