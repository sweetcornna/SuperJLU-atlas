set(webview2_version "1.0.3537.50")
set(webview2_sha256 "5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa")
set(webview2_package "${CMAKE_CURRENT_BINARY_DIR}/microsoft.web.webview2.${webview2_version}.nupkg")
set(webview2_url "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${webview2_version}/microsoft.web.webview2.${webview2_version}.nupkg")
if(NOT EXISTS "${webview2_package}")
    file(DOWNLOAD "${webview2_url}" "${webview2_package}" TLS_VERIFY ON
         EXPECTED_HASH "SHA256=${webview2_sha256}")
endif()
file(SHA256 "${webview2_package}" actual_sha256)
if(NOT actual_sha256 STREQUAL webview2_sha256)
    message(FATAL_ERROR "Unexpected WebView2 SDK SHA-256: ${actual_sha256}")
endif()
set(webview2_dir "${CMAKE_CURRENT_BINARY_DIR}/webview2-${webview2_version}")
if(NOT EXISTS "${webview2_dir}/build/native/include/WebView2.h")
    file(ARCHIVE_EXTRACT INPUT "${webview2_package}" DESTINATION "${webview2_dir}")
endif()
if(CMAKE_VS_PLATFORM_NAME STREQUAL "ARM64" OR
   (NOT CMAKE_VS_PLATFORM_NAME AND CMAKE_SYSTEM_PROCESSOR MATCHES "^(ARM64|aarch64)$"))
    set(webview2_arch arm64)
elseif(CMAKE_SIZEOF_VOID_P EQUAL 8)
    set(webview2_arch x64)
else()
    set(webview2_arch x86)
endif()

find_program(ATLAS_NODE node REQUIRED)
set(root "${CMAKE_CURRENT_SOURCE_DIR}/../..")
file(GLOB_RECURSE shared_sources CONFIGURE_DEPENDS LIST_DIRECTORIES false
    "${root}/packages/core/src/*" "${root}/packages/core/scripts/*"
    "${root}/packages/ui/src/*" "${root}/packages/ui/scripts/*"
    "${root}/packages/design/generated/*" "${root}/packages/design/scripts/*"
    "${root}/packages/design/icons/*"
    "${root}/scripts/build-windows/*.mjs" "${root}/scripts/build-windows/*.ts"
    "${root}/scripts/build-windows/*.ps1"
    "headless/*" "testpage/*")
set(asset_dir "${generated}/assets-${ATLAS_DEBUG_BRIDGE}")
set(asset_outputs "${asset_dir}/resources.rc" "${asset_dir}/assets.generated.h"
    "${asset_dir}/widget-strings.generated.h")
add_custom_command(OUTPUT ${asset_outputs}
    COMMAND "${ATLAS_NODE}" "${root}/scripts/build-windows/assets.mjs" "${asset_dir}" "${ATLAS_DEBUG_BRIDGE}"
    WORKING_DIRECTORY "${root}"
    DEPENDS ${shared_sources} "${root}/package-lock.json" "${root}/assets/brand/superjlu.ico"
        "${root}/packages/core/package.json" "${root}/packages/ui/package.json" "${root}/packages/design/tokens.json"
        "res/superjlu.manifest"
    VERBATIM)
add_custom_target(atlas-assets DEPENDS ${asset_outputs})

add_executable(superjlu WIN32 src/main.cpp src/desktop.cpp src/assets.cpp ${asset_outputs})
add_dependencies(superjlu atlas-assets)
target_include_directories(superjlu PRIVATE "${asset_dir}" "${root}/packages/design/generated/c"
    "${webview2_dir}/build/native/include")
target_compile_definitions(superjlu PRIVATE
    "ATLAS_VERSION=L\"${ATLAS_VERSION}\"" "ATLAS_BUILD=L\"${ATLAS_BUILD}\""
    "ATLAS_DEBUG_BRIDGE=$<BOOL:${ATLAS_DEBUG_BRIDGE}>")
target_link_options(superjlu PRIVATE /MANIFEST:NO)
target_link_libraries(superjlu PRIVATE atlas-native
    "${webview2_dir}/build/native/${webview2_arch}/WebView2LoaderStatic.lib"
    cabinet dwmapi gdi32 user32 shlwapi windowscodecs version)
