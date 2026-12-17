extern _printf, 
section .text
global _main
_main:
    push rbp
    mov rbp, rsp
    sub rsp, 8
    sub rsp, 0
    lea r10, [rel Lstr.0]
    mov QWORD [rbp - 8], r10
    mov rdi, QWORD [rbp - 8]
    call _printf
    add rsp, 0
    mov eax, 0
    mov rsp, rbp
    pop rbp
    ret
    mov eax, 0
    mov rsp, rbp
    pop rbp
    ret
section .data
Lstr.0: db "Hello, Fractal!", 10, 0
