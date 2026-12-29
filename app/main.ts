import { mount } from "svelte";
import "@fontsource-variable/dm-sans";
import "@fontsource/caveat/latin-600.css";
import "./globals.css";
import App from "./App.svelte";
mount(App, { target: document.getElementById("root")! });
