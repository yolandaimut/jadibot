// konfigurasi tailwind cli terkompilasi untuk seluruh halaman html dan es module xu core
export default {
  darkMode: 'class',
  content: [
    './public/*.html',
    './public/*.js',
    './core/socket-routes.js'
  ],
  theme: {
    extend: {}
  },
  plugins: []
};
