cmake_minimum_required(VERSION 3.16)
project(whats_new_state_tests LANGUAGES CXX)

# Offline narrow tests compile real sources, not copies or stubs.
set(CMAKE_CXX_STANDARD 17)
get_filename_component(SERVER_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../.." ABSOLUTE)
set(WHATS_NEW_THIRD_PARTY "${SERVER_ROOT}/third_party" CACHE PATH "Existing unpacked third-party sources")
if(NOT EXISTS "${WHATS_NEW_THIRD_PARTY}/rapidjson/include/rapidjson/document.h" OR
   NOT EXISTS "${WHATS_NEW_THIRD_PARTY}/googletest/googletest/src/gtest-all.cc")
    message(FATAL_ERROR "Set WHATS_NEW_THIRD_PARTY to an existing rapidjson/googletest source directory")
endif()
set(BUILD_GMOCK OFF CACHE BOOL "" FORCE)
set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
add_subdirectory("${WHATS_NEW_THIRD_PARTY}/googletest" "${CMAKE_CURRENT_BINARY_DIR}/googletest")

add_executable(whats_new_state_tests
    "${SERVER_ROOT}/src/modules/global/core/WhatsNewStateStore.cpp"
    "${SERVER_ROOT}/src/test/modules/global/core/WhatsNewStateStoreTest.cpp")
if(NOT WIN32)
    target_sources(whats_new_state_tests PRIVATE
        "${SERVER_ROOT}/src/modules/global/protocol/WhatsNewProtocol.cpp"
        "${SERVER_ROOT}/msinsight/src/base/ProtocolUtil.cpp"
        "${SERVER_ROOT}/src/test/modules/global/protocol/WhatsNewProtocolTest.cpp")
else()
    message(STATUS "Narrow Windows target tests the store; protocol UTs also belong to the full insight_test target")
endif()
target_include_directories(whats_new_state_tests PRIVATE
    "${WHATS_NEW_THIRD_PARTY}/rapidjson/include/rapidjson"
    "${WHATS_NEW_THIRD_PARTY}/sqlite/include"
    "${SERVER_ROOT}/msinsight/include"
    "${SERVER_ROOT}/msinsight/include/base"
    "${SERVER_ROOT}/msinsight/include/utils"
    "${SERVER_ROOT}/msinsight/src/utils"
    "${SERVER_ROOT}/src/modules/defs"
    "${SERVER_ROOT}/src/modules/global/core"
    "${SERVER_ROOT}/src/modules/global/protocol")
# On ELF/Mach-O only the real base-info routines are needed; discard unrelated framework code.
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(whats_new_state_tests PRIVATE -ffunction-sections -fdata-sections
        -Wall -Wextra -Wno-unknown-pragmas -Wno-unused-parameter)
    if(APPLE)
        target_link_options(whats_new_state_tests PRIVATE -Wl,-dead_strip)
    else()
        target_link_options(whats_new_state_tests PRIVATE -Wl,--gc-sections)
    endif()
endif()
target_link_libraries(whats_new_state_tests PRIVATE gtest_main)
if(WIN32)
    target_link_libraries(whats_new_state_tests PRIVATE userenv advapi32)
endif()
enable_testing()
add_test(NAME whats_new_state_tests COMMAND whats_new_state_tests)
