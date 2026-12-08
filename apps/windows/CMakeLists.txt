cmake_minimum_required(VERSION 3.24)
cmake_policy(SET CMP0091 NEW)
project(SuperJLUAtlasWindows LANGUAGES CXX RC)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(ATLAS_VERSION "2.0.0" CACHE STRING "Version shown by host.info")
set(ATLAS_BUILD "development" CACHE STRING "Build identifier shown by host.info")
option(ATLAS_DEBUG_BRIDGE "Build the loopback simulator and test page into the executable" OFF)
set(ATLAS_ALLOWLIST "" CACHE FILEPATH "Override the core allowlist with a JSON array")
set(allowlist "${CMAKE_CURRENT_SOURCE_DIR}/../../packages/core/src/allowlist.ts")
if(ATLAS_ALLOWLIST)
    set(allowlist "${ATLAS_ALLOWLIST}")
elseif(NOT EXISTS "${allowlist}")
    set(allowlist "${CMAKE_CURRENT_SOURCE_DIR}/cmake/allowlist.json")
endif()

if(NOT MSVC)
    message(FATAL_ERROR "Build with MSVC and the Windows SDK")
endif()

add_compile_definitions(UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX _WIN32_WINNT=0x0A00)
add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:/utf-8;/W4;/permissive->"
    "$<$<AND:$<COMPILE_LANGUAGE:CXX>,$<CONFIG:Release>>:/O1;/GL;/Gy>")
add_link_options("$<$<CONFIG:Release>:/LTCG;/OPT:REF;/OPT:ICF>")

set(generated "${CMAKE_CURRENT_BINARY_DIR}/generated")
file(MAKE_DIRECTORY "${generated}")
add_custom_command(OUTPUT "${generated}/allowlist.generated.h"
    COMMAND "${CMAKE_COMMAND}" "-DINPUT=${allowlist}" "-DOUTPUT=${generated}/allowlist.generated.h"
            -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/allowlist.cmake"
    DEPENDS "${allowlist}" cmake/allowlist.cmake VERBATIM)

add_library(atlas-native STATIC src/common.cpp src/storage.cpp src/http.cpp src/tray-state.cpp
    "${generated}/allowlist.generated.h")
target_include_directories(atlas-native PUBLIC src PRIVATE "${generated}")
target_link_libraries(atlas-native PUBLIC bcrypt crypt32 advapi32 shell32 ole32 winhttp windowsapp)

include(CTest)
if(BUILD_TESTING)
    target_compile_definitions(atlas-native PUBLIC ATLAS_STORAGE_TESTS)
    add_executable(atlas-native-tests tests/native.cpp tests/durable-write.cpp tests/tray-state.cpp)
    target_link_libraries(atlas-native-tests PRIVATE atlas-native)
    add_test(NAME native-bridge COMMAND atlas-native-tests
        "${CMAKE_CURRENT_SOURCE_DIR}/tests/vectors/jlut1.json" "${generated}/interop")
    foreach(bug IN ITEMS R7W-1 R7W-3 R7W-4 R7W-5 R7W-S10 W9-1 W9-3)
        add_test(NAME ${bug} COMMAND atlas-native-tests ${bug} "${generated}/interop")
    endforeach()
endif()

include(cmake/shell.cmake)
