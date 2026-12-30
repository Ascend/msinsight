message(STATUS "===============================third party cmake begin==============================")

set(THIRD_PARTY_DIR ${HOME_DIR}/third_party)

# Only the raw block decoder from the pinned LZ4 release is compiled into the server.
set(LZ4_LIB_DIR ${THIRD_PARTY_DIR}/lz4/lib)
file(SHA256 "${LZ4_LIB_DIR}/lz4.c" LZ4_SOURCE_HASH)
file(SHA256 "${LZ4_LIB_DIR}/lz4.h" LZ4_HEADER_HASH)
if(NOT LZ4_SOURCE_HASH STREQUAL "9396f7de527bc8435de9c7569fb7998e56545a84b4f3c2d808c0235c01774539" OR
   NOT LZ4_HEADER_HASH STREQUAL "26b82efc53d1570f3b54eef02e9c4764c1ad374ff03cac04e2ced5ea4d4c552f")
    message(FATAL_ERROR "Unexpected LZ4 sources. Use LZ4 v1.10.0 with core.autocrlf=false (see download_third_party.py).")
endif()
configure_file("${LZ4_LIB_DIR}/LICENSE" "${EXECUTABLE_OUTPUT_PATH}/licenses/LZ4.txt" COPYONLY)

message(STATUS "THIRD_PARTY_DIR: ${THIRD_PARTY_DIR}")

# googletest
set(GTEST_INCLUDE_DIR ${THIRD_PARTY_DIR}/googletest/googletest/include)
message(STATUS "GTEST_INCLUDE_DIR: ${GTEST_INCLUDE_DIR}")

# googlemock
set(GMOCK_INCLUDE_DIR ${THIRD_PARTY_DIR}/googletest/googlemock/include)
message(STATUS "GMOCK_INCLUDE_DIR: ${GMOCK_INCLUDE_DIR}")

# sqlite
set(SQLITE_INCLUDE_DIR ${THIRD_PARTY_DIR}/sqlite/include)
message(STATUS "SQLITE_INCLUDE_DIR: ${SQLITE_INCLUDE_DIR}")

# libuv
set(LIBUV_INCLUDE_DIR ${THIRD_PARTY_DIR}/libuv/include)
message(STATUS "LIBUV_INCLUDE_DIR: ${LIBUV_INCLUDE_DIR}")

# rapidjson
set(RAPIDJSON_INCLUDE_DIR ${THIRD_PARTY_DIR}/rapidjson/include/rapidjson)
message(STATUS "RAPIDJSON_INCLUDE_DIR: ${RAPIDJSON_INCLUDE_DIR}")

# uSockets
set(U_SOCKETS_INCLUDE_DIR ${THIRD_PARTY_DIR}/uSockets/src)
message(STATUS "U_SOCKETS_INCLUDE_DIR: ${U_SOCKETS_INCLUDE_DIR}")

# uSockets source code
set(U_SOCKETS_SRC_DIR ${THIRD_PARTY_DIR}/uSockets/src)
message(STATUS "U_SOCKETS_SRC_DIR: ${U_SOCKETS_SRC_DIR}")

# uWebSockets
set(U_WEBSOCKETS_INCLUDE_DIR ${THIRD_PARTY_DIR}/uWebSockets/src)
message(STATUS "U_WEBSOCKETS_INCLUDE_DIR: ${U_WEBSOCKETS_INCLUDE_DIR}")

# third party include source
include_directories(${RAPIDJSON_INCLUDE_DIR})
include_directories(${LIBUV_INCLUDE_DIR})
include_directories(${U_SOCKETS_INCLUDE_DIR})
include_directories(${U_WEBSOCKETS_INCLUDE_DIR})
include_directories(${SQLITE_INCLUDE_DIR})

# uWebSockets & uSockets source
aux_source_directory(${U_SOCKETS_SRC_DIR} U_SOCKETS_SRC)
aux_source_directory(${U_SOCKETS_SRC_DIR}/crypto U_SOCKETS_SRC_CRYPTO)
aux_source_directory(${U_SOCKETS_SRC_DIR}/eventing U_SOCKETS_SRC_EVENTING)
aux_source_directory(${U_SOCKETS_SRC_DIR}/internal U_SOCKETS_SRC_INTERNAL)

list(APPEND U_SOCKETS_SRC_LIST
        ${U_SOCKETS_SRC}
        ${U_SOCKETS_SRC_CRYPTO}
        ${U_SOCKETS_SRC_EVENTING}
        ${U_SOCKETS_SRC_INTERNAL})

add_subdirectory(${THIRD_PARTY_DIR})

message(STATUS "===============================third party cmake end==============================")
