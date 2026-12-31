import { mount } from 'svelte';
import App from './App.svelte';
import Failure from './Failure.svelte';
import Installer from './Installer.svelte';
import Question from './Question.svelte';
import type { InstallView, SaveQuestion } from '../../shared/domain';
import './styles/tokens.css';

const target = document.getElementById('app')!;
const view = location.hash && (JSON.parse(decodeURIComponent(location.hash.slice(1))) as { failed?: string; saves?: { title: string; question: SaveQuestion }; install?: InstallView });
if (!view) mount(App, { target });
else if (view.install) mount(Installer, { target, props: view.install });
else if (view.saves) mount(Question, { target, props: view.saves });
else mount(Failure, { target, props: { message: view.failed ?? '' } });
