project('superjlu-linux', 'c', version: '2.0.0', meson_version: '>=1.3',
  default_options: ['c_std=c11', 'warning_level=2', 'buildtype=release', 'b_lto=true', 'strip=true'])

add_project_arguments('-D_GNU_SOURCE', '-ffunction-sections', '-fdata-sections', language: 'c')
add_project_link_arguments('-Wl,--gc-sections', language: 'c')
conf = configuration_data()
version = get_option('release_version')
if version == ''
  version = meson.project_version()
elif not get_option('prepared_assets')
  # Prepared Flatpak assets and their version come from this native build.
  release = run_command(find_program('node'), files('../../scripts/build-common/version.mjs'), version,
    check: true).stdout().split('\n')
  version = release[0].split('=')[1]
endif
conf.set_quoted('APP_VERSION', version)
package_conf = configuration_data({'PACKAGE_VERSION': version})
configure_file(input: 'data/version.in', output: 'version', configuration: package_conf,
  install_dir: get_option('datadir') / 'superjlu')
conf.set10('APP_DEBUG', get_option('debug_bridge'))
configure_file(output: 'config.h', configuration: conf)

python = find_program('python3')
glib_compile_resources = find_program('glib-compile-resources')
root = meson.current_source_dir() / '../..'
design = root / 'packages/design/generated'
if get_option('prepared_assets')
  assets = files('packaging/prepared-assets.c')
  icon = files('packaging/io.github.sweetcornna.SuperJLU.png')
else
  npm = find_program('npm')
  thumbnailer = find_program('gdk-pixbuf-thumbnailer')
  vector = configure_file(input: [design / 'brand-mark.svg', design / 'widget-theme.json', root / 'packages/design/tokens.json'],
    output: 'io.github.sweetcornna.SuperJLU.svg', command: [python, files('tools/brand.py'), '@INPUT@', '@OUTPUT@'])
  icon = configure_file(input: vector, output: 'io.github.sweetcornna.SuperJLU.png',
    command: [thumbnailer, '-s', '256', '@INPUT@', '@OUTPUT@'])
  assets = custom_target('assets', output: 'assets.c', depfile: 'assets.d', command: [python,
    files('tools/assets.py'), meson.current_source_dir(), glib_compile_resources, npm, '@OUTPUT@', '@DEPFILE@',
    get_option('debug_bridge') ? 'debug' : 'release'], env: {'RELEASE_VERSION': version})
endif
allowlist = custom_target('allowlist', input: files('../../packages/core/src/allowlist.ts'), output: 'allowlist.h',
  command: [python, files('tools/allowlist.py'), '@INPUT@', '@OUTPUT@'])

gio = dependency('gio-2.0', version: '>=2.80')
json = dependency('json-glib-1.0')
secret = dependency('libsecret-1')
crypto = dependency('gnutls')
soup = dependency('libsoup-3.0')
pixbuf = dependency('gdk-pixbuf-2.0')
executable('superjlu', 'src/main.c', 'src/host.c', 'src/desktop.c', 'src/tray.c', 'src/storage.c',
  'src/crypto.c', 'src/http.c', 'src/http-policy.c', 'src/json.c',
  'src/headless.c', 'src/wall-clock.c', 'src/autostart.c', assets, allowlist,
  include_directories: include_directories('../../packages/design/generated/c'),
  dependencies: [gio, dependency('gio-unix-2.0'), json, secret, crypto, dependency('gtk4', version: '>=4.12'),
    dependency('webkitgtk-6.0', version: '>=2.42'), dependency('javascriptcoregtk-6.0'),
    soup, pixbuf], install: true)
install_data('data/io.github.sweetcornna.SuperJLU.desktop', install_dir: get_option('datadir') / 'applications')
install_data('data/io.github.sweetcornna.SuperJLU.metainfo.xml', install_dir: get_option('datadir') / 'metainfo')
install_data(icon, install_dir: get_option('datadir') / 'icons/hicolor/256x256/apps')

if get_option('debug_bridge')
  crypto_test = executable('crypto-test', 'tests/crypto-test.c', 'src/crypto.c',
    include_directories: include_directories('src'), dependencies: [gio, crypto, json])
  test('JLUT1', crypto_test, args: [files('tests/vectors/jlut1.json')])
  clock_test = executable('wall-clock-test', 'tests/wall-clock-test.c', 'src/wall-clock.c',
    include_directories: include_directories('src'), dependencies: [gio])
  test('L2/L3 wall clock and Shanghai renewal', clock_test)
  autostart_test = executable('autostart-test', 'tests/autostart-test.c', 'src/autostart.c',
    include_directories: include_directories('src'), dependencies: [gio])
  test('L3/L8-2/L9-2/L10-1 autostart entry and executable target', autostart_test)
  http_policy_test = executable('http-policy-test', 'tests/http-policy-test.c', 'src/http-policy.c',
    allowlist, include_directories: include_directories('src'),
    dependencies: [gio, json, soup])
  test('L4 HTTP hostname policy', http_policy_test)
  storage_service_test = executable('storage-service-test', 'tests/storage-service-test.c',
    'src/storage.c', 'src/json.c', 'src/crypto.c', include_directories: include_directories('src'),
    dependencies: [gio, json, secret, crypto, soup])
  test('L11 unavailable Secret Service', storage_service_test)
  test('L11 missing default keyring', find_program('dbus-run-session'),
    args: ['--', '/usr/bin/python3', files('tests/no-default-keyring.py'), storage_service_test])
endif
