project('superjlu-linux', 'c', version: '2.0.0', meson_version: '>=1.3',
  default_options: ['c_std=c11', 'warning_level=2', 'buildtype=release', 'b_lto=true', 'strip=true'])

add_project_arguments('-D_GNU_SOURCE', '-ffunction-sections', '-fdata-sections', language: 'c')
add_project_link_arguments('-Wl,--gc-sections', language: 'c')
conf = configuration_data()
conf.set_quoted('APP_VERSION', meson.project_version())
conf.set10('APP_DEBUG', get_option('debug_bridge'))
configure_file(output: 'config.h', configuration: conf)

python = find_program('python3')
glib_compile_resources = find_program('glib-compile-resources')
assets = custom_target('assets', output: 'assets.c', command: [python,
  files('tools/assets.py'), meson.current_source_dir(), glib_compile_resources, '@OUTPUT@',
  get_option('debug_bridge') ? 'test' : 'release'],
  build_always_stale: true)
allowlist = custom_target('allowlist', output: 'allowlist.h', command: [python,
  files('tools/allowlist.py'), meson.current_source_dir() / '../../packages/core/src/allowlist.ts', '@OUTPUT@'],
  build_always_stale: true)

gio = dependency('gio-2.0', version: '>=2.80')
json = dependency('json-glib-1.0')
secret = dependency('libsecret-1')
crypto = dependency('gnutls')
executable('superjlu', 'src/main.c', 'src/host.c', 'src/desktop.c', 'src/tray.c', 'src/storage.c',
  'src/crypto.c', 'src/http.c', 'src/headless.c', assets, allowlist,
  dependencies: [gio, dependency('gio-unix-2.0'), json, secret, crypto, dependency('gtk4', version: '>=4.12'),
    dependency('webkitgtk-6.0', version: '>=2.42'), dependency('javascriptcoregtk-6.0'),
    dependency('libsoup-3.0'), dependency('gdk-pixbuf-2.0')], install: true)
install_data('data/io.github.sweetcornna.SuperJLU.desktop', install_dir: get_option('datadir') / 'applications')
install_data('data/io.github.sweetcornna.SuperJLU.metainfo.xml', install_dir: get_option('datadir') / 'metainfo')
install_data('data/ui/io.github.sweetcornna.SuperJLU.svg', install_dir: get_option('datadir') / 'icons/hicolor/scalable/apps')

if get_option('debug_bridge')
  crypto_test = executable('crypto-test', 'tests/crypto-test.c', 'src/crypto.c',
    include_directories: include_directories('src'), dependencies: [gio, crypto, json])
  test('JLUT1', crypto_test, args: [files('tests/vectors/jlut1.json')])
endif
