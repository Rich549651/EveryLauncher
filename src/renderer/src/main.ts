import { mount } from 'svelte';
import App from './App.svelte';
import Failure from './Failure.svelte';
import './styles/tokens.css';

const target = document.getElementById('app')!;
const failure = /^#failed=(.*)$/.exec(location.hash)?.[1];
if (failure === undefined) mount(App, { target });
else mount(Failure, { target, props: { message: decodeURIComponent(failure) } });
