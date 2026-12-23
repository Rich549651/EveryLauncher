import { mount } from 'svelte';
import App from './App.svelte';
import Failure from './Failure.svelte';
import Question from './Question.svelte';
import type { SaveQuestion } from '../../shared/domain';
import './styles/tokens.css';

const target = document.getElementById('app')!;
const view = location.hash && (JSON.parse(decodeURIComponent(location.hash.slice(1))) as { failed?: string; saves?: { title: string; question: SaveQuestion } });
if (!view) mount(App, { target });
else if (view.saves) mount(Question, { target, props: view.saves });
else mount(Failure, { target, props: { message: view.failed ?? '' } });
